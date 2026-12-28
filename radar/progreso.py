"""Indicador de actividad en la terminal: qué está haciendo la ingesta ahora.

Por qué existe: la ingesta se pasa la mayor parte del tiempo esperando a que
conteste PLACSP —timeout de 120 s y hasta cuatro intentos por URL, con esperas
de 2, 4 y 8 s entre medias— y durante ese rato no imprimía absolutamente nada.
Desde fuera es indistinguible de un cuelgue, y quien lanza start.command acaba
matando con Ctrl+C una descarga que iba bien.

El módulo no cambia lo que hace la ingesta: solo la cuenta en voz alta. Lo hace
desde un hilo aparte que repinta cada 100 ms, porque los tramos mudos son
justamente aquellos en los que el hilo principal está bloqueado leyendo de un
socket y no puede imprimir nada por su cuenta.

Con terminal (stdout es un TTY) pinta una sola línea que se sobrescribe:

    ⠹ etapa 3/4 · placsp:agregadas · el histórico de 2025 (año 2 de 3) · descargando 84,2 MB/133,0 MB (63%) a 1,4 MB/s · 2.950 fichas · 1m 12s

Cuando la salida es un fichero —la tarea de cada mañana escribe en
data/ingest.log— no hay repintado posible, así que suelta una línea cada 30 s.
El registro queda legible y además dice en qué punto exacto se atascó.

Todas las funciones son inocuas si nadie ha llamado a `iniciar()`: los módulos
de red y el pipeline las invocan siempre, y en los tests o en `radar.py match`
simplemente no hacen nada.
"""

from __future__ import annotations

import itertools
import json
import logging
import os
import shutil
import sys
import threading
import time
from collections import deque
from contextlib import contextmanager
from pathlib import Path

from . import rutas

RAIZ = rutas.CODIGO

RUEDA = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
INTERVALO_PINTADO = 0.1   # s entre repintados cuando hay terminal
INTERVALO_LOG = 30.0      # s entre líneas sueltas cuando la salida es un fichero
INTERVALO_ESTADO = 1.0    # s entre instantáneas escritas a disco
BORRAR_LINEA = "\r\x1b[K"

# La velocidad es la de los últimos segundos y no la media desde que empezó la página:
# con la media, una descarga que se para sigue diciendo «900 kB/s» durante minutos.
VENTANA_VELOCIDAD = 15.0  # s que se miran hacia atrás
ENTRE_MUESTRAS = 0.5      # s entre apuntes de cuánto se lleva
# A partir de cuánto sin recibir un solo byte se dice, en vez de dar una velocidad.
SILENCIO = 10.0

# Lo que se hace con todo ya descargado, y cómo se cuenta. Antes estos pasos no decían
# nada, y la pantalla se quedaba dos minutos en la última fuente («Cataluña — 39 fichas»)
# como si fuera ella la que tardaba.
PASOS_FINALES = {
    "uniendo anuncios": "Uniendo los anuncios europeos con su expediente español",
    "completando fichas": "Completando la comunidad y la fecha de fin de cada contrato",
    "extendiendo el triaje": "Pasando a los anuncios nuevos lo que ya habías decidido "
                             "sobre su expediente",
    "evaluando perfiles": "Comparando lo nuevo con tus términos de búsqueda",
    "clasificando por temática": "Clasificando las licitaciones por temática",
    "enlazando consultas": "Buscando qué licitación ha salido de cada consulta previa",
}

# La ingesta y el servidor son procesos distintos, así que los contadores en memoria
# no le sirven a la aplicación: se publica una instantánea aquí y el servidor la lee.
# Es lo que permite que la carga inicial se vea avanzar en la pantalla mientras la
# base sigue creciendo por detrás.
ESTADO = rutas.DIR_DATOS / "progreso.json"


def _miles(n: int) -> str:
    return f"{n:,}".replace(",", ".")


def _tam(n: int) -> str:
    if n < 1024:
        return f"{n} B"
    if n < 1024 * 1024:
        return f"{n / 1024:.0f} kB"
    return f"{n / (1024 * 1024):.1f} MB".replace(".", ",")


def _dur(segundos: float) -> str:
    s = int(segundos)
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m {s % 60:02d}s"
    return f"{s // 3600}h {(s % 3600) // 60:02d}m"


def _ritmo(bytes_por_s: float) -> str:
    """En MB por segundo, y por debajo de 1 MB/s en kB por segundo.

    Con un decimal en los megas porque sin él todas las descargas de menos de 2 MB/s se
    quedarían en «1 MB/s». Y en kB cuando va despacio porque PLACSP a veces manda a 5 kB/s,
    y eso en megas es «0,0 MB/s»: parece parada cuando sigue bajando. Lo mismo hace
    `fmtVelocidad()` en busqueda.js.
    """
    kb = round(bytes_por_s / 1024)
    if kb >= 1024:
        return f"{bytes_por_s / (1024 * 1024):.1f} MB/s".replace(".", ",")
    return f"{kb} kB/s" if kb else "menos de 1 kB/s"


def _quedan(segundos: float) -> str:
    """Lo que falta, redondeado: la velocidad cambia y unos segundos exactos bailarían."""
    minutos = round(segundos / 60)
    if segundos < 60:
        return "queda menos de 1 min"
    if minutos == 1:
        return "queda 1 min"
    if minutos < 90:
        return f"quedan unos {minutos} min"
    return f"quedan unas {round(segundos / 3600)} h"


def _de(texto: str) -> str:
    """«de» delante de un nombre que ya trae artículo, contrayendo «de el» en «del».

    Los nombres de las fuentes y de las tareas se guardan con su artículo («el
    histórico de 2026», «la Plataforma de Contratación del Estado») porque así se
    pueden meter en una frase tal cual; lo único que no sale solo es esa contracción.
    """
    return f"del {texto[3:]}" if texto.startswith("el ") else f"de {texto}"


class _Indicador:
    """Estado compartido entre el hilo que trabaja y el hilo que lo cuenta."""

    def __init__(self) -> None:
        # Reentrante: el manejador de logging borra la línea con el cerrojo ya
        # tomado por `imprimir()`.
        self._cerrojo = threading.RLock()
        self._parada = threading.Event()
        self._hilo: threading.Thread | None = None
        self._salida = sys.stdout
        self._tty = False
        self._pintada = False
        self._mudo = False
        self._rueda = itertools.cycle(RUEDA)

        self._inicio = 0.0
        self._ultimo_log = 0.0
        self._ultimo_estado = 0.0
        self._estado: Path | None = None
        self._etapa = 0
        self._etapas = 0
        self._etiqueta = ""
        self._coste = ""
        self._detalle_etapa = ""
        self._fuente = ""
        self._titulo = ""
        self._tarea = ""
        self._fase = ""
        # Instante en que arrancó la descarga en curso, para poder dar la velocidad.
        # Sin ella, una descarga sin `Content-Length` no tiene ninguna señal de vida:
        # ni porcentaje, ni ficheros, ni fichas. Solo los MB, y no se sabe si suben.
        self._t_bytes = 0.0
        # Contadores del camino caliente (uno por ficha procesada): se leen y
        # escriben sin cerrojo a propósito. Asignar un int es atómico y no
        # merece la pena pagar un lock 130.000 veces por una cifra decorativa.
        self._paginas = 0
        self._bytes = 0
        # Los bytes que ha leído ESTE intento, que no son los mismos que `_bytes`
        # cuando una descarga se reanuda: allí `_bytes` arranca con lo que ya había
        # en el `.parcial` para que la barra no vuelva a cero, y repartir esos 1,2 GB
        # heredados entre los tres segundos que lleva el intento nuevo daba
        # «400 MB/s». Dos contadores porque son dos preguntas: cuánto hay y a qué
        # ritmo llega.
        self._bytes_medidos = 0
        self._bytes_total = 0
        # Cuánto se llevaba en cada momento reciente, de donde sale la velocidad, y cuándo
        # llegó el último trozo. El doble de lo que cabe en la ventana, para que siempre
        # haya un apunte anterior a ella.
        self._muestras: deque = deque(
            maxlen=int(2 * VENTANA_VELOCIDAD / ENTRE_MUESTRAS))
        self._ultimo_byte = 0.0
        self._fichas = 0
        self._subtarea = 0
        self._subtareas = 0
        # Un indicador por fuente cuando se descargan a la vez (ver `a_la_vez`). En cada
        # uno, `_acabada` dice cómo ha terminado: None mientras sigue, «bien» o «error».
        self._hijas: list[_Indicador] = []
        self._acabada: str | None = None
        # Cuándo cambió por última vez algo de lo que cuenta: bytes, fichas, fase... Es lo
        # que distingue «va lento» de «se ha quedado clavado», y lo que mira el vigilante
        # (`vigilante.py`). El reloj de `segundos` no entra: avanza aunque nada se mueva.
        self._huella: tuple = ()
        self._ultimo_avance = 0.0

    # -- ciclo de vida ----------------------------------------------------

    def iniciar(self, salida=None, estado: Path | None = ESTADO) -> None:
        """Arranca el hilo que pinta. Se puede llamar dos veces sin romper nada."""
        if os.environ.get("RADAR_SIN_PROGRESO"):
            return
        with self._cerrojo:
            if self._hilo is not None:
                return
            self._estado = Path(estado) if estado else None
            self._salida = salida or sys.stdout
            try:
                self._tty = self._salida.isatty()
            except (AttributeError, ValueError):
                self._tty = False
            self._inicio = time.monotonic()
            self._ultimo_log = self._inicio
            self._ultimo_estado = 0.0  # que el primer tic publique ya
            self._ultimo_avance = self._inicio
            self._huella = ()
            self._mudo = False
            self._parada.clear()
            self._hilo = threading.Thread(
                target=self._bucle, name="progreso", daemon=True
            )
            self._hilo.start()

    def parar(self) -> None:
        hilo = self._hilo
        self._parada.set()
        if hilo is not None:
            hilo.join(timeout=1.0)
        with self._cerrojo:
            self.limpiar()
            # La instantánea se borra al terminar: si se quedara, la aplicación
            # mostraría la barra de la carga anterior mientras la siguiente todavía
            # no ha escrito la suya.
            if self._estado is not None:
                self._estado.unlink(missing_ok=True)
            self._hilo = None
            self._fuente = ""
            self._titulo = ""
            self._tarea = ""
            self._fase = ""
            self._etapa = self._etapas = 0
            self._etiqueta = self._coste = self._detalle_etapa = ""

    @property
    def activo(self) -> bool:
        return self._hilo is not None

    # -- lo que reporta quien trabaja -------------------------------------

    def etapa(self, numero: int, total: int, etiqueta: str = "",
              coste: str = "", detalle: str = "") -> None:
        """Etapa de la carga inicial: «2 de 3, histórico de plataformas agregadas».

        Es lo único que da una idea de cuánto queda en total, porque el avance dentro
        de una fuente no dice nada de las que vienen después.

        `coste` y `detalle` son los textos que ya describen cada etapa en
        `ETAPAS_PRIMERA_CARGA` («unos 5 GB de descarga y 15 min de proceso»). Se guardan
        para que la aplicación pueda decir que la espera es larga *por diseño*: es la
        diferencia entre parecer colgada y parecer ocupada.
        """
        with self._cerrojo:
            self._etapa = numero
            self._etapas = total
            self._etiqueta = etiqueta
            self._coste = coste
            self._detalle_etapa = detalle

    def fuente(self, nombre: str, titulo: str = "") -> None:
        """Empieza una fuente nueva: reinicia los contadores de esta etapa.

        `titulo` es el nombre de la fuente en castellano, para la interfaz;
        `nombre` es el técnico, que es el que sirve para buscar en el log.
        """
        with self._cerrojo:
            self._fuente = nombre
            self._titulo = titulo
            self._tarea = ""
            self._fase = ""
            self._paginas = 0
            self._bytes = 0
            self._bytes_medidos = 0
            self._bytes_total = 0
            self._fichas = 0
            self._subtarea = 0
            self._subtareas = 0
            self._hijas = []

    def a_la_vez(self, fuentes: list[tuple[str, str]]) -> list[_Indicador]:
        """Empiezan varias fuentes a la vez: un indicador para cada una, en ese orden.

        Cada uno lo mueve el hilo de su fuente (ver `contando_en`), y este los junta: en la
        terminal, en la frase y en la instantánea. Dura hasta la siguiente `fuente()`.
        """
        hijas = []
        for nombre, titulo in fuentes:
            hija = _Indicador()
            hija.fuente(nombre, titulo)
            hija._inicio = self._inicio
            hijas.append(hija)
        with self._cerrojo:
            self.fuente("varias fuentes")
            self._hijas = hijas
        return hijas

    def acabar(self, *, error: bool = False) -> None:
        """Esta fuente, de las que van a la vez, ha terminado."""
        self._acabada = "error" if error else "bien"

    def tarea(self, texto: str) -> None:
        """Qué trozo de la fuente se está haciendo: «histórico de 2025 (año 2 de 3)».

        Sin esto, la etapa más larga —tres años de la Plataforma del Estado— se ve
        desde fuera como una sola cosa interminable, sin manera de saber por dónde va.
        """
        self._tarea = texto

    def fase(self, texto: str) -> None:
        self._fase = texto

    def subtarea(self, indice: int, total: int) -> None:
        """Avance dentro de una tarea cuyo tamaño se conoce: fichero N de M del ZIP."""
        self._subtarea = indice
        self._subtareas = total

    def procesando(self) -> None:
        """Marca 'procesando' sin tocar nada si ya lo estaba (camino caliente)."""
        if self._fase != "procesando":
            self._fase = "procesando"

    def pagina(self) -> None:
        self._paginas += 1

    def fichas(self, n: int) -> None:
        self._fichas = n

    def bytes_totales(self, n: int | None) -> None:
        self._bytes_total = n or 0

    def sumar_bytes(self, n: int) -> None:
        self._bytes += n
        self._bytes_medidos += n
        ahora = time.monotonic()
        self._ultimo_byte = ahora
        if not self._muestras or ahora - self._muestras[-1][0] >= ENTRE_MUESTRAS:
            self._muestras.append((ahora, self._bytes_medidos))

    def reiniciar_bytes(self, heredados: int = 0) -> None:
        """Nueva petición: el contador vuelve a `heredados`, las páginas no.

        `heredados` son los bytes que una descarga reanudada ya trae en el `.parcial`.
        Cuentan para la barra —si no, reanudar al 95% la haría volver a cero y
        parecería que se empieza otra vez— pero NO para la velocidad, que se mide
        aparte: ver `_bytes_medidos`.
        """
        self._bytes = heredados
        self._bytes_medidos = 0
        self._bytes_total = 0
        self._muestras.clear()
        self._t_bytes = self._ultimo_byte = time.monotonic()

    def _velocidad(self) -> float:
        """Bytes por segundo en los últimos `VENTANA_VELOCIDAD` segundos. 0 si aún no hay
        qué medir o si ha dejado de llegar.

        El medio segundo de guarda evita la cifra absurda del primer tic, cuando el
        primer trozo de un mega se ha leído en milésimas.

        Se mide sobre `_bytes_medidos` y no sobre `_bytes` justamente por las
        reanudaciones: lo que ya estaba en disco no se ha descargado ahora.
        """
        if not self._bytes_medidos or not self._t_bytes:
            return 0.0
        ahora = time.monotonic()
        if ahora - self._t_bytes <= 0.5 or self._callada():
            return 0.0
        # Desde el último apunte anterior a la ventana; si no lo hay, desde el principio.
        # `tuple` copia de una vez: el hilo que descarga sigue apuntando mientras tanto.
        desde, habia = self._t_bytes, 0
        for cuando, llevaba in tuple(self._muestras):
            if cuando > ahora - VENTANA_VELOCIDAD:
                break
            desde, habia = cuando, llevaba
        return max(0.0, (self._bytes_medidos - habia) / (ahora - desde))

    def _callada(self) -> float:
        """Segundos que lleva la descarga sin recibir nada, si ya son como para decirlo."""
        if not self._ultimo_byte or not self._fase.startswith("descargando"):
            return 0.0
        callada = time.monotonic() - self._ultimo_byte
        return callada if callada >= SILENCIO else 0.0

    def _falta(self) -> float | None:
        """Segundos que le quedan a esta página o fichero al ritmo de ahora."""
        vel = self._velocidad()
        if not vel or self._bytes_total <= self._bytes:
            return None
        return (self._bytes_total - self._bytes) / vel

    def _huella_fuente(self) -> tuple:
        return (self._fuente, self._tarea, self._fase, self._paginas, self._bytes,
                self._fichas, self._subtarea, self._acabada)

    def _anotar_avance(self, ahora: float) -> None:
        """Si algo de lo que cuenta ha cambiado desde el último tic, eso es avanzar.

        Se compara en el tic y no en cada `sumar_bytes()` porque esos son el camino
        caliente: una tupla cada décima de segundo no se nota; una por trozo de 64 kB, sí.
        """
        huella = (self._etapa, *self._huella_fuente(),
                  *(h._huella_fuente() for h in self._hijas))
        if huella != self._huella:
            self._huella = huella
            self._ultimo_avance = ahora

    def sin_avance(self) -> float:
        """Segundos desde el último avance. 0 si no hay indicador en marcha."""
        hilo = self._hilo
        if hilo is None or not hilo.is_alive():
            # Sin hilo nadie anota el avance, y la cifra solo crecería: mejor no decir
            # nada que acusar de atasco a una ingesta que no se está mirando.
            return 0.0
        return max(0.0, time.monotonic() - self._ultimo_avance)

    # -- pintado ----------------------------------------------------------

    def limpiar(self) -> None:
        """Borra la línea de estado para que otro pueda escribir donde estaba."""
        with self._cerrojo:
            if self._pintada and self._tty:
                self._salida.write(BORRAR_LINEA)
                self._salida.flush()
                self._pintada = False

    def imprimir(self, texto: str = "") -> None:
        """print() que no se pisa con la línea de estado."""
        with self._cerrojo:
            self.limpiar()
            print(texto, file=self._salida, flush=True)

    def _resumen(self) -> str:
        partes = []
        if self._etapas:
            partes.append(f"etapa {self._etapa}/{self._etapas}")
        if self._hijas:
            listas = [h for h in self._hijas if h._acabada]
            if listas:
                partes.append(f"{len(listas)} de {len(self._hijas)} fuentes listas")
            partes += [f"{h._fuente.split(':')[-1]}: {h._detalle()}"
                       for h in self._hijas if not h._acabada]
        else:
            partes += self._partes_fuente()
        partes.append(_dur(time.monotonic() - self._inicio))
        return " · ".join(partes)

    def _partes_fuente(self) -> list[str]:
        partes = [self._fuente or "preparando"]
        if self._tarea:
            partes.append(self._tarea)
        if self._paginas:
            partes.append(f"pág. {self._paginas}")
        if self._fase:
            fase = self._fase
            if self._bytes and fase.startswith("descargando"):
                if self._bytes_total:
                    pct = 100 * self._bytes / self._bytes_total
                    fase += f" {_tam(self._bytes)}/{_tam(self._bytes_total)} ({pct:.0f}%)"
                else:
                    fase += f" {_tam(self._bytes)}"
                vel, falta = self._velocidad(), self._falta()
                if vel:
                    fase += f" a {_ritmo(vel)}"
                if falta:
                    fase += f", {_quedan(falta)}"
                if self._callada():
                    fase += f", sin recibir nada desde hace {_dur(self._callada())}"
            partes.append(fase)
        if self._subtareas:
            partes.append(f"fichero {self._subtarea}/{self._subtareas}")
        if self._fichas:
            partes.append(f"{_miles(self._fichas)} fichas")
        return partes

    def _descargado(self) -> str:
        """«3,1 MB de 13,0 MB (24%) · 32 kB/s · quedan unos 5 min»."""
        partes = [_tam(self._bytes)]
        if self._bytes_total:
            pct = 100 * self._bytes / self._bytes_total
            partes[0] += f" de {_tam(self._bytes_total)} ({pct:.0f}%)"
        vel, falta, callada = self._velocidad(), self._falta(), self._callada()
        if vel:
            partes.append(_ritmo(vel))
        if falta:
            partes.append(_quedan(falta))
        if callada:
            partes.append(f"no llega nada desde hace {_dur(callada)}")
        return " · ".join(partes)

    def _pagina_actual(self) -> str:
        """«página 2: ». Lo que falta es de esta página: no se sabe cuántas hay detrás."""
        return f"página {self._paginas}: " if self._paginas else ""

    def _detalle(self) -> str:
        """Lo de una fuente en pocas palabras, para su línea cuando van varias a la vez."""
        fichas = "1 ficha" if self._fichas == 1 else f"{_miles(self._fichas)} fichas"
        if self._acabada == "error":
            return "ha fallado; se reintenta en la próxima búsqueda"
        if self._acabada:
            return f"lista, {fichas}" if self._fichas else "sin novedades"
        if self._fase.startswith("descargando"):
            return self._pagina_actual() + self._descargado()
        if self._fase.startswith("falló el intento"):
            return f"se ha cortado: {self._fase}"
        if self._fichas and not self._fase.startswith(("conectando", "reconectando")):
            return f"leyendo, {fichas}"
        return "esperando a que conteste"

    def _frase_a_la_vez(self) -> str:
        """La frase cuando van varias. Lo de cada una va aparte, en su línea."""
        faltan = [h for h in self._hijas if not h._acabada]
        listas = len(self._hijas) - len(faltan)
        cuenta = ""
        if listas:
            cuenta = f" {listas} de {len(self._hijas)} ya {'está' if listas == 1 else 'están'}."
        if not faltan:
            return "Guardando lo que ha llegado."
        if len(faltan) == 1:
            return faltan[0]._frase() + (f" Las otras {listas} fuentes ya están."
                                         if listas > 1 else "")
        vel = sum(h._velocidad() for h in faltan if h._fase.startswith("descargando"))
        ritmo = f", a {_ritmo(vel)} en total" if vel else ""
        return f"Trayendo las novedades de {len(faltan)} fuentes a la vez{ritmo}.{cuenta}"

    def _frase(self) -> str:
        """Lo mismo que `_resumen()`, en castellano llano y para la interfaz.

        Se compone aquí y no en el JavaScript por la misma razón que `resumen`: que la
        terminal y la aplicación cuenten lo mismo. La línea de la terminal se recorta
        al ancho disponible y tiene que ser telegráfica; esta no, y es la que responde
        a la única pregunta que se hace quien mira la pantalla diez minutos: ¿esto
        sigue vivo y qué está haciendo?
        """
        if self._hijas:
            return self._frase_a_la_vez()
        if self._fuente in PASOS_FINALES:
            # En la carga inicial detrás de esta etapa vienen otras, con más que bajar.
            hecho = ("Lo de esta etapa ya está descargado" if self._etapas
                     else "Ya está todo descargado")
            leidas = f" — {_miles(self._fichas)} fichas" if self._fichas else ""
            return f"{hecho}. {PASOS_FINALES[self._fuente]}{leidas}."
        quien = self._titulo or self._fuente or "las fuentes"
        qué = f"{self._tarea} {_de(quien)}" if self._tarea else quien

        # Cada fase pone su propia preposición: lo que va bien detrás de «descargando»
        # no encaja detrás de «conectando», y una plantilla única obliga a escribir
        # frases que suenan a máquina.
        # Se compara por prefijo y no por igualdad: la fase de una descarga reanudada
        # es «descargando, reanudando», y con un `==` se colaba hasta la rama de las
        # fichas y decía «Leyendo las fichas del histórico de 2026 — 118.133 leídas»
        # mientras en realidad estaba bajando el ZIP.
        if self._fase.startswith("descargando"):
            detalle = self._pagina_actual() + self._descargado()
            if "reanudando" in self._fase:
                # Decirlo importa: quien vio cortarse la descarga no entiende por qué
                # la barra sale ya casi llena si nadie le cuenta que se reanuda.
                frase = f"Reanudando la descarga {_de(qué)} — {detalle}."
            else:
                frase = f"Descargando {qué} — {detalle}."
            if self._fichas:
                frase += f" Ya van {_miles(self._fichas)} fichas de esta fuente."
            return frase
        # Los reintentos dejaron de ser un parpadeo el día que las descargas grandes
        # empezaron a reintentar: estas dos fases pueden estar en pantalla minutos, y
        # sin rama propia caían en la de las fichas, que no viene a cuento.
        if self._fase.startswith(("conectando", "reconectando")):
            return f"Conectando con el servidor para traer {qué}."
        if self._fase.startswith("falló el intento"):
            return f"Se ha cortado la descarga {_de(qué)}: {self._fase}."
        if self._fase == "leyendo el zip":
            return f"Abriendo el fichero comprimido {_de(qué)}."
        if self._subtareas:
            return (f"Leyendo una a una las fichas {_de(qué)} — fichero "
                    f"{self._subtarea} de {self._subtareas} · "
                    f"{_miles(self._fichas)} leídas.")
        if self._fichas:
            return f"Leyendo las fichas {_de(qué)} — {_miles(self._fichas)} leídas."
        return f"Preparando {qué}."

    # -- instantánea para la aplicación -----------------------------------

    def instantanea(self) -> dict:
        """Lo que se publica a disco. Se llama con el cerrojo tomado.

        Cuando van varias fuentes a la vez, los campos de siempre son los de la primera
        que no ha terminado, y lo de cada una va en `fuentes`.
        """
        if self._hijas:
            una = next((h for h in self._hijas if not h._acabada), self._hijas[-1])
            return {
                **una.instantanea(),
                "etapa": self._etapa, "etapas": self._etapas, "etiqueta": self._etiqueta,
                "coste": self._coste, "detalle_etapa": self._detalle_etapa,
                "segundos": round(time.monotonic() - self._inicio, 1),
                "sin_avance": round(self.sin_avance(), 1),
                "resumen": self._resumen(),
                "frase": self._frase(),
                "fuentes": [{
                    "nombre": h._fuente,
                    "titulo": h._titulo or h._fuente,
                    "estado": h._acabada or "en_marcha",
                    "fase": h._fase,
                    "bytes": h._bytes,
                    "bytes_total": h._bytes_total,
                    "fichas": h._fichas,
                    "detalle": h._detalle(),
                } for h in self._hijas],
            }
        return {
            "etapa": self._etapa,
            "etapas": self._etapas,
            "etiqueta": self._etiqueta,
            "coste": self._coste,
            "detalle_etapa": self._detalle_etapa,
            "fuente": self._fuente,
            "titulo": self._titulo,
            "tarea": self._tarea,
            "fase": self._fase,
            "paginas": self._paginas,
            "bytes": self._bytes,
            "bytes_total": self._bytes_total,
            "bytes_por_s": round(self._velocidad()),
            "quedan_s": round(self._falta() or 0) or None,
            "subtarea": self._subtarea,
            "subtareas": self._subtareas,
            "fichas": self._fichas,
            "segundos": round(time.monotonic() - self._inicio, 1),
            # Cuánto lleva sin moverse nada. Con esto la aplicación puede decir «va
            # lento» o «parece atascada» sin adivinarlo comparando instantáneas.
            "sin_avance": round(self.sin_avance(), 1),
            # El mismo texto que se ve en la terminal, para que la aplicación no
            # tenga que recomponerlo y las dos cuenten lo mismo.
            "resumen": self._resumen(),
            # Y la versión en castellano llano, que es la que se lee en pantalla.
            "frase": self._frase(),
        }

    def _publicar(self) -> None:
        """Escribe la instantánea de forma atómica.

        Con el cerrojo tomado. El `replace` sobre un temporal del mismo directorio es
        lo que evita que el servidor lea un JSON a medio escribir; sin él, la barra
        parpadearía a cero cada vez que coincidieran lectura y escritura.
        """
        if self._estado is None:
            return
        tmp = self._estado.with_suffix(self._estado.suffix + ".tmp")
        try:
            self._estado.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps(self.instantanea()), encoding="utf-8")
            tmp.replace(self._estado)
        except OSError:
            # No poder publicar el progreso no es motivo para tumbar una ingesta que
            # va bien; en la terminal se sigue viendo.
            tmp.unlink(missing_ok=True)

    def _bucle(self) -> None:
        while not self._parada.is_set():
            try:
                self._tic()
            except (OSError, ValueError):
                # La terminal se ha cerrado debajo. Callar es mejor que reventar
                # la ingesta por no poder pintar una línea decorativa. Pero solo se deja
                # de PINTAR: el hilo sigue, porque también es el que anota el avance y
                # publica la instantánea. Si muriera aquí, el vigilante vería la ingesta
                # parada para siempre y la abortaría por haber cerrado una ventana.
                self._mudo = True
            # Sin terminal basta con despertarse una vez por segundo: quien
            # decide si toca escribir es `_tic` comparando contra INTERVALO_LOG.
            self._parada.wait(
                INTERVALO_PINTADO if self._tty else min(1.0, INTERVALO_LOG)
            )

    def _tic(self) -> None:
        with self._cerrojo:
            if not self._fuente:
                return

            # Se publica pase lo que pase con la terminal: cuando la ingesta corre en
            # segundo plano no hay terminal que mirar, y es justo entonces cuando la
            # aplicación necesita la instantánea.
            ahora = time.monotonic()
            self._anotar_avance(ahora)
            if ahora - self._ultimo_estado >= INTERVALO_ESTADO:
                self._ultimo_estado = ahora
                self._publicar()

            if self._mudo:
                return

            if self._tty:
                # Se recorta al ancho de la terminal: si la línea envuelve, el \r
                # vuelve al principio de la última fila y deja basura pegada.
                ancho = shutil.get_terminal_size((80, 24)).columns
                linea = f"{next(self._rueda)} {self._resumen()}"[: max(ancho - 1, 20)]
                self._salida.write(f"{BORRAR_LINEA}{linea}")
                self._salida.flush()
                self._pintada = True
                return

            if ahora - self._ultimo_log >= INTERVALO_LOG:
                self._ultimo_log = ahora
                print(f"  ... {self._resumen()}", file=self._salida, flush=True)


_IND = _Indicador()


class ManejadorLog(logging.StreamHandler):
    """StreamHandler que borra la línea de estado antes de escribir.

    Sin esto, cada `log.info` se mezcla con el indicador y deja restos de la
    línea anterior colgando al final del mensaje.
    """

    def emit(self, record: logging.LogRecord) -> None:
        with _IND._cerrojo:
            _IND.limpiar()
            super().emit(record)


# El indicador de cada hilo. La capa de red y los conectores cuentan lo que hacen sin
# saber en qué hilo están: con varias fuentes a la vez, lo suyo va al indicador de su
# fuente, y en el hilo principal, al de siempre.
_HILO = threading.local()


@contextmanager
def contando_en(indicador: _Indicador):
    """Lo que cuente este hilo aquí dentro va a `indicador` (ver `a_la_vez`)."""
    _HILO.indicador = indicador
    try:
        yield
    finally:
        _HILO.indicador = None


def _en_su_hilo(metodo: str):
    def llamar(*args, **kwargs):
        indicador = getattr(_HILO, "indicador", None) or _IND
        return getattr(indicador, metodo)(*args, **kwargs)
    llamar.__name__ = metodo
    llamar.__doc__ = getattr(_Indicador, metodo).__doc__
    return llamar


# Fachada del módulo: el resto del código llama a estas y no al objeto.
iniciar = _IND.iniciar
parar = _IND.parar
etapa = _IND.etapa
a_la_vez = _IND.a_la_vez
instantanea = _IND.instantanea
sin_avance = _IND.sin_avance
limpiar = _IND.limpiar
imprimir = _IND.imprimir
# Las que llama quien descarga, que puede ser el hilo de una fuente.
fuente = _en_su_hilo("fuente")
tarea = _en_su_hilo("tarea")
fase = _en_su_hilo("fase")
subtarea = _en_su_hilo("subtarea")
procesando = _en_su_hilo("procesando")
pagina = _en_su_hilo("pagina")
fichas = _en_su_hilo("fichas")
bytes_totales = _en_su_hilo("bytes_totales")
sumar_bytes = _en_su_hilo("sumar_bytes")
reiniciar_bytes = _en_su_hilo("reiniciar_bytes")
