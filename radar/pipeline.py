"""Orquestación de la ingesta: construir fuentes, recorrerlas y guardar.

Cada fuente se ingiere de forma aislada. Si una falla, se registra el error en
`ingest_log` y se sigue con las demás: perder Cataluña una mañana no debe impedir
ver lo que ha publicado PLACSP.
"""

from __future__ import annotations

import logging
import queue
import sqlite3
import threading
import time
import zipfile

from . import db, net, progreso, vigilante
from .matching import Perfil, terminos_para_consultas
from .sources.catalunya import FuenteCatalunya
from .sources.placsp import DATASETS as DATASETS_PLACSP, FuentePLACSP
from .sources.ted import FuenteTED

log = logging.getLogger(__name__)

# Nombre corto en la CLI -> constructor
FUENTES_DISPONIBLES = (
    [f"placsp:{d}" for d in DATASETS_PLACSP] + ["placsp", "ted", "catalunya"]
)

# El mismo nombre, dicho para quien no ha visto nunca esta base. El técnico sigue siendo
# el de `fuente.nombre`, que es el que hay que poder buscar en el log; este es el que se
# lee en la pantalla mientras la carga inicial se pasa dos horas trabajando.
TITULOS_FUENTE = {
    "placsp:licitaciones": "la Plataforma de Contratación del Estado",
    "placsp:agregadas": "las plataformas de las comunidades autónomas",
    "placsp:consultas_previas": "las consultas preliminares al mercado",
    "ted": "el diario oficial de la Unión Europea",
    "catalunya": "la contratación pública de Cataluña",
}

# Años de histórico que pide la carga inicial: el actual y los dos anteriores.
ANIOS_PRIMERA_CARGA = 3

# Páginas del feed diario que pide la etapa de cierre. El backfill trae los ZIP
# anuales, que se publican con retraso; sin esta pasada, el tramo entre la fecha de
# corte del ZIP y hoy no lo trae nadie, porque en cuanto se escribe el cursor la
# ingesta incremental solo mira hacia delante.
PAGINAS_CIERRE = 12

# Etapas de la carga inicial, de la más barata a la más cara. El orden no es estético:
# la primera llena la bandeja en minutos y por eso es la que se hace antes de abrir la
# aplicación; la tercera es la que cuesta 5 GB y hasta un par de horas, y se deja
# corriendo por detrás mientras ya se puede trabajar.
#
# El reparto de coste y provecho está medido sobre una base ya construida (449.094
# licitaciones, 2.934 coincidencias): TED y Cataluña filtran en servidor y aportan
# ~1.400 anuncios casi gratis; `placsp:licitaciones` aporta 974 y cuesta 5 GB. Las
# cifras absolutas han crecido desde entonces, pero la proporción y el reparto de coste
# —que es lo que decide el orden de las etapas— siguen igual.
ETAPAS_PRIMERA_CARGA = [
    {
        "etiqueta": "Anuncios europeos y de Cataluña",
        "fuentes": ["ted", "catalunya"],
        "historico": True,
        "coste": "unos minutos, apenas ocupa disco",
        "detalle": "las dos fuentes filtran en servidor, así que solo llega lo que "
                   "encaja con tus términos",
    },
    {
        "etiqueta": "Histórico de plataformas agregadas y consultas previas",
        "fuentes": ["placsp:agregadas", "placsp:consultas_previas"],
        "historico": True,
        "coste": "unos 360 MB de descarga, lo que tarde depende de tu conexión, "
                 "y unos 4 minutos de proceso",
        "detalle": "cubre Cataluña, Andalucía, País Vasco, Madrid, Galicia, Navarra "
                   "y La Rioja",
    },
    {
        "etiqueta": "Histórico de la Plataforma del Estado",
        "fuentes": ["placsp:licitaciones"],
        "historico": True,
        # No se anuncia un total a propósito. Medido: con los ZIP ya en la caché son 17
        # minutos de proceso, y bajándolos a 0,8 MB/s fueron casi dos horas. La descarga
        # manda, y varía casi dos órdenes de magnitud según la línea de cada uno; el
        # proceso solo depende de la máquina y sí se puede prometer.
        "coste": "unos 5 GB de descarga, lo que tarde depende de tu conexión, "
                 "y unos 15 minutos de proceso",
        "detalle": "es el que trae las otras diez comunidades y el que llena "
                   "Vencimientos y Adjudicatarios",
    },
    {
        "etiqueta": "Novedades desde el corte del histórico",
        "fuentes": None,  # todas
        "historico": False,
        "coste": "unos minutos",
        "detalle": "cierra el hueco entre la fecha del último ZIP anual y hoy, y deja "
                   "los cursores listos para la ingesta diaria",
    },
]


def anios_primera_carga(hoy) -> list[int]:
    """El año en curso y los anteriores. `hoy` se pasa para poder fijarlo en tests."""
    return list(range(hoy.year - ANIOS_PRIMERA_CARGA + 1, hoy.year + 1))


def construir_fuentes(nombres: list[str] | None, perfiles: list[Perfil],
                      *, dias_ventana: int = 30,
                      paginas_primera_vez: int = 1) -> list:
    """Instancia los conectores pedidos.

    A las fuentes que filtran en servidor (TED, Cataluña) se les pasan los CPV y
    términos de los perfiles para no descargar el país entero. El filtrado fino
    se hace después en local.

    `paginas_primera_vez` solo lo usa PLACSP, y solo cuando no hay cursor todavía.
    Lo sube la carga inicial para cerrar el tramo entre el corte del ZIP anual y hoy.
    """
    cpv, terminos = terminos_para_consultas(perfiles)

    if not nombres:
        # `placsp:agregadas` es el dataset donde PLACSP recoge las comunidades con
        # plataforma propia. Medido sobre el feed diario, cubre País Vasco (65
        # entradas), Galicia (15) y Navarra (6) además de Cataluña, Andalucía y
        # Madrid, con los campos al 100%. Es decir: los tres huecos que parecían
        # exigir conectores nativos ya estaban cubiertos aquí.
        nombres = [
            "placsp:licitaciones",
            "placsp:agregadas",
            "placsp:consultas_previas",
            "ted",
            "catalunya",
        ]

    fuentes = []
    for nombre in nombres:
        if nombre == "placsp":
            fuentes.extend(
                FuentePLACSP(d, paginas_primera_vez=paginas_primera_vez)
                for d in DATASETS_PLACSP
            )
        elif nombre.startswith("placsp:"):
            fuentes.append(FuentePLACSP(nombre.split(":", 1)[1],
                                        paginas_primera_vez=paginas_primera_vez))
        elif nombre == "ted":
            fuentes.append(FuenteTED(cpv, terminos, dias_ventana=dias_ventana))
        elif nombre == "catalunya":
            fuentes.append(FuenteCatalunya(cpv, terminos, dias_ventana=dias_ventana))
        else:
            raise ValueError(
                f"Fuente desconocida: {nombre}. Disponibles: {', '.join(FUENTES_DISPONIBLES)}"
            )
    return fuentes


def ingerir(con: sqlite3.Connection, fuentes: list, *, anios: list[int] | None = None,
            reiniciar_cursor: bool = False) -> dict:
    """Ejecuta la ingesta. Devuelve un resumen por fuente.

    `reiniciar_cursor` olvida por dónde se quedó la última vez y vuelve a pedir la
    ventana completa. Hace falta cuando cambia la forma de interpretar los datos:
    los registros ya guardados no se reprocesan solos, porque la ingesta
    incremental —con razón— solo pide lo publicado desde la última ejecución.

    Lo escrito se guarda antes de cada descarga, además de cada 2.000 fichas. Las
    fuentes descargan dentro del propio bucle que va guardando, así que sin esto la
    transacción seguía abierta —con el cerrojo de escritura tomado— mientras se
    esperaba a la red, y la bandeja no podía guardar nada durante minutos.
    """
    with net.antes_de_cada_descarga(con.commit):
        return _ingerir(con, fuentes, anios=anios, reiniciar_cursor=reiniciar_cursor)


def _ingerir(con: sqlite3.Connection, fuentes: list, *, anios: list[int] | None,
             reiniciar_cursor: bool) -> dict:
    if reiniciar_cursor:
        for fuente in fuentes:
            db.escribir_cursor(con, fuente.nombre, None)
        con.commit()
    # El histórico va de una en una: son ZIP de cientos de megas que se procesan ficha a
    # ficha, y ahí lo que manda es el proceso y no la espera.
    if anios or len(fuentes) < 2:
        resumen = {f.nombre: _una_fuente(con, f, anios) for f in fuentes}
    else:
        resumen = _a_la_vez(con, fuentes)
    _reagrupar(con, resumen)
    return resumen


class _Marcha:
    """Una fuente en curso: su fila de `ingest_log` y lo que va guardando."""

    def __init__(self, con: sqlite3.Connection, fuente):
        self.con, self.fuente = con, fuente
        self.vistos = self.nuevos = self.actualizados = 0
        self.frescura: str | None = None
        self.log_id = db.abrir_ingest(con, fuente.nombre)

    def guardar(self, lic) -> None:
        self.vistos += 1
        estado = db.guardar(self.con, lic)
        self.nuevos += estado == "nueva"
        self.actualizados += estado == "actualizada"

    def preparar(self) -> str | None:
        """Por dónde se quedó: devuelve el cursor y le da a la fuente su ETag."""
        fila = db.leer_cursor(self.con, self.fuente.nombre)
        cursor = fila["cursor"] if fila else None
        usar_etag = getattr(self.fuente, "usar_etag", None)
        if usar_etag:
            usar_etag(fila["etag"] if cursor else None)
        return cursor

    def apuntar(self) -> None:
        """Ha llegado hasta el final: se apunta por dónde va y lo al día que está."""
        nuevo_cursor = self.fuente.cursor_nuevo()
        if nuevo_cursor:
            # El ETag, siempre junto a su cursor: con uno nuevo y el otro viejo, un 304
            # daría por traído lo que nunca llegó.
            etag = getattr(self.fuente, "etag_nuevo", None)
            db.escribir_cursor(self.con, self.fuente.nombre, nuevo_cursor,
                               etag() if etag else None)
        # Lo más reciente que tiene la fuente, sin filtrar por nuestros términos: con eso
        # `consultas.salud` sabe si la fuente está parada. TED no lo da.
        medir = getattr(self.fuente, "frescura", None)
        self.frescura = medir() if medir else None

    def cerrar(self, error: str | None) -> dict:
        nombre = self.fuente.nombre
        self.con.commit()
        db.cerrar_ingest(
            self.con, self.log_id, vistos=self.vistos, nuevos=self.nuevos,
            actualizados=self.actualizados, error=error, frescura=self.frescura,
        )
        self.con.commit()
        estado_txt = (f"ERROR: {error}" if error
                      else f"{self.nuevos} nuevas, {self.actualizados} actualizadas")
        log.info("%-28s %6d vistas · %s", nombre, self.vistos, estado_txt)
        return {"vistos": self.vistos, "nuevos": self.nuevos,
                "actualizados": self.actualizados, "error": error}


def _texto_error(nombre: str, exc: BaseException) -> str:
    """Lo que se apunta de una fuente que no ha terminado. Las demás siguen."""
    if isinstance(exc, vigilante.Atascada):
        # El vigilante ha cortado esta fuente porque llevaba un cuarto de hora sin
        # moverse. Se trata como cualquier otro fallo: se guarda lo que ya había
        # llegado, el cursor no se toca —la próxima búsqueda la retoma— y se sigue
        # con las demás. Un PLACSP clavado no tiene por qué dejarte sin TED.
        error = f"atascada: {exc}"
        log.error("Fuente %s cortada: %s", nombre, error)
    else:
        error = f"{type(exc).__name__}: {exc}"
        log.error("Fuente %s falló: %s", nombre, error)
    return error


def _una_fuente(con: sqlite3.Connection, fuente, anios: list[int] | None) -> dict:
    """Trae y guarda una fuente entera, en este mismo hilo."""
    progreso.fuente(fuente.nombre, TITULOS_FUENTE.get(fuente.nombre, fuente.nombre))
    marcha = _Marcha(con, fuente)
    error = None
    try:
        if anios:
            for i, anio in enumerate(anios, 1):
                progreso.tarea(f"el histórico de {anio} (año {i} de {len(anios)})")
                # Cada año va en su propio try. PLACSP no publica el ZIP anual de
                # todos los años en todos los datasets, y con un try único para
                # todos, un 404 en uno se llevaba por delante los que sí existen.
                # Por el mismo motivo se recogen los fallos de fichero y no solo los
                # de red: un ZIP de la caché que no se puede leer —iCloud vacía los
                # ficheros grandes de las carpetas sincronizadas— dejaba los años
                # siguientes sin intentar siquiera.
                try:
                    for lic in fuente.historico(anio):
                        progreso.procesando()
                        marcha.guardar(lic)
                        progreso.fichas(marcha.vistos)
                        if marcha.vistos % 2000 == 0:
                            con.commit()
                            log.info("  %s %s: %d procesadas...",
                                     fuente.nombre, anio, marcha.vistos)
                except (net.ErrorRed, zipfile.BadZipFile, OSError) as exc:
                    if isinstance(exc, net.ErrorRed) and exc.codigo == 404:
                        # No es una avería: ese año no existe para este dataset.
                        # Si se contara como error, una carga inicial que fue bien
                        # acabaría diciendo «alguna fuente ha fallado».
                        log.info("%s: no hay histórico publicado de %s",
                                 fuente.nombre, anio)
                        continue
                    log.warning("%s %s falló: %s; se sigue con los demás años",
                                fuente.nombre, anio, exc)
                    error = error or f"{type(exc).__name__}: {exc}"
                con.commit()
        else:
            progreso.tarea(TAREA_NOVEDADES)
            for lic in fuente.incremental(marcha.preparar()):
                progreso.procesando()
                marcha.guardar(lic)
                progreso.fichas(marcha.vistos)
                if marcha.vistos % 2000 == 0:
                    con.commit()
            marcha.apuntar()
    except (Exception, vigilante.Atascada) as exc:  # noqa: BLE001 - se aísla la fuente
        error = _texto_error(fuente.nombre, exc)
    return marcha.cerrar(error)


TAREA_NOVEDADES = "las novedades desde la última descarga"

# Fichas descargadas que pueden estar esperando a guardarse. Con tope, para que una fuente
# rápida no se meta entera en memoria si la base va por detrás.
COLA_MAX = 500


def _traer(fuente, cursor: str | None, indicador, cola: queue.Queue, marcha: _Marcha,
           cortada: threading.Event) -> None:
    """El hilo de una fuente: descarga e interpreta, y deja cada ficha en la cola.

    No toca la base. Lo último que deja es el final: None si ha ido bien, o la excepción.
    """
    def dejar(ficha, final=None) -> bool:
        while not cortada.is_set():
            try:
                cola.put((marcha, ficha, final), timeout=0.5)
                return True
            except queue.Full:
                continue
        return False

    final = None
    with progreso.contando_en(indicador):
        try:
            progreso.tarea(TAREA_NOVEDADES)
            for lic in fuente.incremental(cursor):
                progreso.procesando()
                if not dejar(lic):
                    return
        except BaseException as exc:  # noqa: BLE001 - la cuenta el hilo principal
            final = exc
    dejar(None, final)


def _a_la_vez(con: sqlite3.Connection, fuentes: list) -> dict:
    """Trae las novedades de todas las fuentes a la vez, cada una en su hilo.

    Casi todo el tiempo se va en esperar a que PLACSP mande a 30 kB/s, y ese ritmo es por
    conexión: tres a la vez traen el triple. Además TED y Cataluña, que contestan en
    segundos, ya no esperan un cuarto de hora a que les toque.

    La base la escribe solo este hilo, con lo que los otros van dejando en la cola.
    """
    indicadores = progreso.a_la_vez(
        [(f.nombre, TITULOS_FUENTE.get(f.nombre, f.nombre)) for f in fuentes])
    cola: queue.Queue = queue.Queue(maxsize=COLA_MAX)
    marchas = [_Marcha(con, f) for f in fuentes]
    pendientes = {}
    for marcha, indicador in zip(marchas, indicadores):
        cortada = threading.Event()
        pendientes[marcha] = (indicador, cortada)
        # `daemon`: si el vigilante corta la búsqueda, un hilo que sigue esperando a la red
        # no puede impedir que el proceso termine.
        threading.Thread(target=_traer, name=f"fuente-{marcha.fuente.nombre}", daemon=True,
                         args=(marcha.fuente, marcha.preparar(), indicador, cola, marcha,
                               cortada)).start()
    resultado = {}

    def terminar(marcha: _Marcha, exc: BaseException | None) -> None:
        indicador, cortada = pendientes[marcha]
        error = None
        try:
            if exc is None:
                marcha.apuntar()
        except Exception as fallo:  # noqa: BLE001 - se aísla la fuente
            exc = fallo
        if exc is not None:
            error = _texto_error(marcha.fuente.nombre, exc)
        cortada.set()
        resultado[marcha] = marcha.cerrar(error)
        indicador.acabar(error=bool(error))
        del pendientes[marcha]

    guardadas = 0
    try:
        while pendientes:
            try:
                marcha, ficha, final = cola.get(timeout=0.2)
            except queue.Empty:
                # Toca esperar a la red: se guarda lo escrito, para no tener tomada la
                # escritura mientras (lo mismo que hace `net.antes_de_cada_descarga`).
                con.commit()
                marcha, ficha, final = cola.get()
            if marcha not in pendientes:
                continue  # la que ya se dio por fallida, que había dejado más en la cola
            if ficha is None:
                terminar(marcha, final)
                continue
            try:
                marcha.guardar(ficha)
            except Exception as exc:  # noqa: BLE001 - se aísla la fuente
                terminar(marcha, exc)
                continue
            pendientes[marcha][0].fichas(marcha.vistos)
            guardadas += 1
            if guardadas % 2000 == 0:
                con.commit()
    except vigilante.Atascada as exc:
        # Solo salta cuando no se mueve NINGUNA, así que se cortan todas las que queden.
        for marcha in list(pendientes):
            terminar(marcha, exc)
    finally:
        for _, cortada in pendientes.values():
            cortada.set()
    return {m.fuente.nombre: resultado[m] for m in marchas}


def _dejar_paso(con: sqlite3.Connection, desde: float) -> float:
    """Guarda y suelta la escritura entre dos pasos largos. Devuelve la hora, para el
    siguiente.

    Con el `commit` a secas no bastaba: el paso siguiente la volvía a tomar al instante, y
    quien esperaba para guardar una nota —SQLite lo reintenta cada 100 ms— no llegaba a
    entrar y acababa en «database is locked».
    """
    con.commit()
    if time.monotonic() - desde > 1:
        time.sleep(0.25)
    return time.monotonic()


def _reagrupar(con: sqlite3.Connection, resumen: dict) -> None:
    """Lo que solo se puede hacer con todo descargado: comparar unos anuncios con otros.

    Cada paso dice qué hace (`progreso.PASOS_FINALES`) y deja paso al terminar: seguidos
    son dos minutos, y mientras se puede estar trabajando en la bandeja.
    """
    # Un anuncio de TED y el de PLACSP del mismo expediente solo se pueden reconocer
    # comparándolos entre sí, así que no puede hacerse al guardar cada fila. Va aquí,
    # una vez terminadas todas las fuentes: si se hiciera por fuente, el anuncio de
    # TED que llega antes que su pareja de PLACSP se quedaría suelto hasta la
    # siguiente ingesta.
    # No entra en `resumen`: quien lo consume espera una entrada por fuente con su
    # campo `error` (radar.py lo recorre para decidir el código de salida).
    #
    # Todo esto recorre la tabla entera (fusión de TED, SDA, fin por expediente, triaje
    # heredado), y solo puede cambiar algo si ha entrado o cambiado alguna ficha. Antes
    # corría siempre: 60-68 s de más en cada búsqueda sin novedades, con la escritura
    # tomada, que es lo que hacía esperar a la bandeja.
    if not any(r["nuevos"] or r["actualizados"] for r in resumen.values()):
        log.info("%-28s sin fichas nuevas ni cambiadas: no hay nada que reagrupar",
                 "post-proceso")
        con.commit()
        return

    progreso.fuente("uniendo anuncios")
    desde = time.monotonic()
    fusion = db.fusionar_grupos_ted(con)
    desde = _dejar_paso(con, desde)
    if fusion["anuncios_fusionados"]:
        log.info(
            "%-28s %6d anuncios unidos a su expediente de PLACSP o Cataluña, %d de ellos "
            "por órgano y título y %d por adjudicataria e importe (%d ambiguos, sin tocar)",
            "dedup ted", fusion["anuncios_fusionados"], fusion["por_organo"],
            fusion["por_adjudicacion"],
            fusion["ambiguos"] + fusion["ambiguos_por_organo"]
            + fusion["ambiguos_por_adjudicacion"],
        )

    # También después de la fusión: el anuncio de TED que acaba de entrar en el expediente
    # de un SDA de PLACSP pasa a serlo, y los anuncios de TED sin comunidad la heredan de
    # su expediente o de su órgano ya conocido en PLACSP/Cataluña.
    progreso.fuente("completando fichas")
    db.propagar_sda(con)
    desde = _dejar_paso(con, desde)
    heredadas_ccaa = db.heredar_ccaa_ted(con)
    desde = _dejar_paso(con, desde)
    if heredadas_ccaa:
        log.info(
            "%-28s %6d anuncios de TED heredan comunidad autónoma",
            "ccaa ted", heredadas_ccaa,
        )
    # Y las adjudicaciones que acaban de entrar en el expediente de su licitación toman
    # de ella la duración para estimar cuándo acaban (sobre todo las de TED).
    db.estimar_fin_por_expediente(con)
    _dejar_paso(con, desde)

    # Va después de la fusión, no antes: un anuncio que acaba de entrar en el grupo de
    # un expediente ya triado tiene que heredar ese triaje aquí. Si no, lo descartado
    # reaparecería en la bandeja al día siguiente por la puerta de atrás.
    progreso.fuente("extendiendo el triaje")
    heredados = db.propagar_revisiones_en_grupos(con)
    if heredados:
        log.info(
            "%-28s %6d anuncios heredan el triaje de su expediente",
            "triaje por expediente", heredados,
        )
    con.commit()
