"""Motor de reglas: decide qué licitaciones interesan y deja constancia de por qué.

El problema real de esta herramienta no es traer datos, es el ruido. Medido sobre
datos reales de Cataluña, las licitaciones de concienciación en ciberseguridad
aparecen con CPV 80511000, 80510000, 79341000, 71316000 y algunas SIN CPV: de cinco
casos verificados, filtrar solo por CPV habría perdido cuatro. Y al revés, buscar
"concienciación" a secas trae campañas de feminización, seguridad vial y consumo
responsable.

De ahí el modelo de tres niveles:

- `terminos_fuertes`: se bastan solos ("phishing", "DMARC", "ingeniería social").
- `terminos_debiles`: ambiguos ("concienciación", "formación"). Solo valen si
  además aparece algo de `contexto_requerido` EN EL TEXTO.
- `cpv_prefijos`: suman puntuación, pero nunca aceptan por sí solos ni sirven como
  contexto. Se probó dejarles hacer de contexto y colaba "servicio de formación
  informática en hojas de cálculo" con el CPV 80533100: el CPV dice que es
  formación en informática, no que tenga nada que ver con seguridad.

`excluir` manda sobre todo lo demás.

Dos lecciones de los datos reales que están grabadas en la configuración:
los términos deben ser RAÍCES ("conscienci" cubre conscienciar, conscienciació y
conscienciación), porque los pliegos usan el verbo tanto como el sustantivo; y hay
que incluir las erratas frecuentes ("phising" con una sola s aparece tal cual en
pliegos publicados).

Cada match guarda su motivo. Sin la traza no se puede afinar el ruido, y el ruido
es lo que hace que la gente deje de abrir la herramienta a las dos semanas.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import sqlite3
from dataclasses import dataclass, field
from pathlib import Path

from . import progreso, rutas
from .db import ahora, escribir_preferencia, leer_preferencia
from .model import componer_texto_reglas, normalizar

log = logging.getLogger(__name__)

RAIZ = rutas.CODIGO
# Los perfiles se editan, así que van con los datos y no con el código: dentro de un
# .app no se puede escribir, y la actualización se lleva el bundle entero por delante.
PERFILES_POR_DEFECTO = rutas.PERFILES
# El de ejemplo sí se versiona; el de cada uno no. Lo que se comparte es la lista del
# equipo, `perfiles.equipo.json`, que se publica a propósito (ver `perfiles_equipo`).
PERFILES_EJEMPLO = rutas.PERFILES_PLANTILLA


def patron(termino: str) -> re.Pattern | None:
    """Compila un término en una expresión que solo casa a PRINCIPIO de palabra.

    Antes se buscaba con `termino in texto`, y eso casaba dentro de otras palabras:
    "formacion" aparecía en "sistemas de in-formación" y metía en la bandeja 612 de
    los 943 matches de una base real, todos con el motivo "término ambiguo:
    formacion" sobre pliegos donde no había ninguna formación. El panel «Por qué ha
    entrado» —que existe justo para poder afinar— estaba mintiendo.

    El ancla va SOLO al principio, y esto es lo importante: el fichero de perfiles
    está escrito con RAÍCES a propósito ("conscienci" cubre conscienciar,
    conscienciació y concienciación), así que cerrar también el final con `\\b`
    rompería la lección nº1 del README y perdería negocio real. Con el ancla solo
    delante, la raíz sigue creciendo hacia la derecha y el falso positivo desaparece:

        "formacion"  vs "informacion"     -> no casa (la 'n' de 'in' es letra)
        "formacio"   vs "de formació"     -> casa
        "conscienci" vs "conscienciació"  -> casa

    Y si el término se escribió con un espacio final se exige además fin de palabra,
    que es lo que ya documentaba el README para las siglas cortas: "ens " busca la
    sigla suelta y no debe casar dentro de "ensayo" ni "enseñanza".
    """
    norm = normalizar(termino)
    nucleo = norm.strip()
    if not nucleo:
        return None
    expresion = r"(?<!\w)" + re.escape(nucleo)
    if norm != norm.rstrip():
        expresion += r"(?!\w)"
    return re.compile(expresion)


def _termino(bruto: str) -> tuple[str, str, re.Pattern] | None:
    """El término listo para comparar: (original, literal, patrón anclado).

    El literal no es redundante. Buscar la regex de los ~100 términos de todos los
    perfiles sobre cada texto costaba 4,2 s más que el `in` de antes sobre esta base
    de 133.000 registros, y casi todo ese tiempo se iba en términos que no aparecen.
    Como el literal es un superconjunto del patrón —`(?<!\\w)formacion` solo puede
    casar donde también casa `formacion`—, se usa de guarda barata: el `in` en C
    descarta, y la regex solo se ejecuta cuando hay algo que afinar.
    """
    pat = patron(bruto)
    if pat is None:
        return None
    return (bruto, normalizar(bruto).strip(), pat)


def _preparar_terminos(brutos: list[str]) -> list[tuple[str, str, re.Pattern]]:
    return [t for t in map(_termino, brutos) if t]


def prefijo_cpv(codigo: str) -> str:
    """Quita los ceros de relleno de un CPV para poder compararlo como prefijo.

    El CPV es jerárquico y los ceros finales marcan el nivel: 72000000 es la división
    «servicios TI», 72500000 el grupo «servicios informáticos», 72514300 una
    subcategoría concreta. El campo se llama `cpv_prefijos` y se comparaba con
    `codigo.startswith(prefijo)`, pero al escribirlos con los ceros ningún prefijo
    llegaba a funcionar como tal: "72514300".startswith("72500000") es falso, así que
    "72500000" solo casaba consigo mismo. Medido sobre una base de 133.000 registros,
    los diez prefijos declarados solo tocaban su código exacto, y la oficina de
    ciberseguridad del Ministerio de Cultura (CPV 72514300) no recibía ni un punto
    del grupo 725 al que pertenece.

    Se dejan al menos dos dígitos: un CPV de una sola cifra no acota nada.
    """
    limpio = "".join(c for c in codigo if c.isdigit())
    if len(limpio) <= 2:
        return limpio
    recortado = limpio.rstrip("0")
    return recortado if len(recortado) >= 2 else limpio[:2]


def _casan(terminos, texto: str):
    """Los originales de los términos que aparecen de verdad en el texto.

    Devuelve un generador: `evaluar` necesita la lista completa para el motivo, pero
    la comprobación de `excluir` corta en el primero como hacía antes.
    """
    return (o for o, literal, pat in terminos if literal in texto and pat.search(texto))



@dataclass
class Perfil:
    nombre: str
    activo: bool = True
    cpv_prefijos: list[str] = field(default_factory=list)
    terminos_fuertes: list[str] = field(default_factory=list)
    terminos_debiles: list[str] = field(default_factory=list)
    contexto_requerido: list[str] = field(default_factory=list)
    excluir: list[str] = field(default_factory=list)
    importe_minimo: float | None = None
    ccaa: list[str] = field(default_factory=list)
    # Prefijos de fuente a los que se limita el perfil (vacío = todas). Permite,
    # por ejemplo, un perfil deliberadamente amplio que solo se aplique a las
    # consultas preliminares de mercado, donde el volumen es pequeño y merece la
    # pena verlo todo.
    fuentes: list[str] = field(default_factory=list)
    # Términos que se envían a las fuentes que filtran en servidor (TED, Cataluña).
    # Si está vacío se usan los `terminos_fuertes`. Existe porque el contexto
    # incluye palabras genéricas ("seguridad", "protección") que como filtro remoto
    # traen decenas de miles de avisos irrelevantes.
    terminos_consulta: list[str] = field(default_factory=list)

    @classmethod
    def desde_dict(cls, d: dict) -> "Perfil":
        conocidos = {f for f in cls.__dataclass_fields__}
        desconocidos = set(d) - conocidos
        if desconocidos:
            raise ValueError(
                f"Perfil '{d.get('nombre', '?')}': claves no reconocidas {sorted(desconocidos)}. "
                f"Válidas: {sorted(conocidos)}"
            )
        if not d.get("nombre"):
            raise ValueError("Todo perfil necesita 'nombre'")
        return cls(**d)

    # Versiones normalizadas, calculadas una vez.
    def preparar(self) -> "Perfil":
        self._fuertes = _preparar_terminos(self.terminos_fuertes)
        self._debiles = _preparar_terminos(self.terminos_debiles)
        self._contexto = _preparar_terminos(self.contexto_requerido)
        self._excluir = _preparar_terminos(self.excluir)

        # Solo para comparar en local. Lo que se manda a TED y Cataluña sigue siendo
        # el código declarado tal cual: TED consulta con `classification-cpv IN (...)`,
        # que exige códigos exactos de 8 dígitos, y mandarle "725" no devolvería nada.
        self._cpv_prefijos = [prefijo_cpv(c) for c in self.cpv_prefijos]

        # Criba: una sola expresión regular con todos los términos que pueden hacer
        # que una licitación entre. La gran mayoría de los 127.000 registros no
        # contiene ninguno, y descartarlos con una pasada en C en lugar de con
        # sesenta comprobaciones en Python baja la evaluación de 3 segundos a unas
        # décimas. `evaluar` exige un término fuerte o uno ambiguo para aceptar, así
        # que si no aparece ninguno no hay nada que mirar.
        #
        # Va con los términos DESNUDOS, sin el ancla de principio de palabra que sí
        # aplica `patron()`. Es a propósito: aquí solo hace falta un superconjunto
        # —quien no pase la criba tampoco pasaría el patrón anclado— y poner el
        # lookbehind en cada rama le quita a `re` la optimización de alternancia de
        # literales, medido sobre esta base: 4,1 s con literales, 32,1 s con el ancla.
        # Los pocos miles de textos que la criba deja pasar de más los descarta
        # después la comprobación término a término, que ya es exacta.
        candidatos = [
            normalizar(t).strip()
            for t in self.terminos_fuertes + self.terminos_debiles
            if normalizar(t).strip()
        ]
        self._criba = (
            re.compile("|".join(re.escape(c) for c in candidatos)) if candidatos else None
        )
        return self


@dataclass
class Resultado:
    casa: bool
    puntuacion: float = 0.0
    motivo: str = ""


def evaluar(perfil: Perfil, texto: str, cpvs: list[str], importe: float | None,
            ccaa: str | None, fuente: str | None = None,
            ya_normalizado: bool = False) -> Resultado:
    """Aplica un perfil a una licitación.

    `ya_normalizado` evita repetir la normalización del texto una vez por perfil.
    La base la guarda hecha (columna `texto_reglas_norm`, la que lee `_SELECT_EVAL`), y
    eso convertía una evaluación de 8,7 segundos sobre 127.000 registros en algo
    instantáneo.
    """
    if not hasattr(perfil, "_fuertes"):
        perfil.preparar()

    if perfil.fuentes and not any((fuente or "").startswith(f) for f in perfil.fuentes):
        return Resultado(False, 0.0, f"perfil limitado a {perfil.fuentes}")

    t = texto if ya_normalizado else normalizar(texto)

    # Criba rápida: si no aparece ningún término que pueda hacerla entrar, fuera.
    if perfil._criba is not None and not perfil._criba.search(t):
        return Resultado(False, 0.0, "sin coincidencias")

    excluido = next(_casan(perfil._excluir, t), None)
    if excluido:
        return Resultado(False, 0.0, f'excluido por "{excluido}"')

    if perfil.ccaa and ccaa and ccaa not in perfil.ccaa:
        return Resultado(False, 0.0, f"fuera del ámbito ({ccaa})")

    # El importe solo descarta cuando se conoce. Muchas licitaciones publican el
    # presupuesto más tarde, y descartarlas por un dato ausente sería peor que
    # dejarlas pasar.
    if perfil.importe_minimo and importe is not None and importe < perfil.importe_minimo:
        return Resultado(False, 0.0, f"importe {importe:.0f} < mínimo {perfil.importe_minimo:.0f}")

    cpv_tocados = [
        c for c in cpvs if any(c.startswith(p) for p in perfil._cpv_prefijos)
    ]
    fuertes = list(_casan(perfil._fuertes, t))
    debiles = list(_casan(perfil._debiles, t))
    contexto = list(_casan(perfil._contexto, t))

    partes: list[str] = []
    puntuacion = 0.0

    if fuertes:
        puntuacion += 3.0 + 0.5 * (len(fuertes) - 1)
        partes.append("término fuerte: " + ", ".join(f'"{f}"' for f in fuertes[:3]))

    # El contexto tiene que estar en el TEXTO. Un CPV de formación informática no
    # convierte un curso de ofimática en una licitación de ciberseguridad.
    hay_contexto = bool(contexto)
    if debiles and hay_contexto:
        puntuacion += 2.0
        partes.append("término ambiguo con contexto: " + ", ".join(f'"{d}"' for d in debiles[:3]))
        partes.append("contexto: " + ", ".join(f'"{c}"' for c in contexto[:3]))
    elif debiles and not fuertes:
        return Resultado(
            False, 0.0,
            f'solo términos ambiguos ({", ".join(debiles[:2])}) sin contexto de seguridad',
        )

    if cpv_tocados:
        puntuacion += 1.0
        partes.append("CPV " + ", ".join(cpv_tocados[:3]))

    # El CPV nunca acepta por sí solo: 80533100 abarca toda la formación
    # informática del país y ahogaría la bandeja.
    if not fuertes and not (debiles and hay_contexto):
        if cpv_tocados:
            return Resultado(False, 0.0, f"solo CPV ({cpv_tocados[0]}), sin señal en el texto")
        return Resultado(False, 0.0, "sin coincidencias")

    if importe is not None and importe >= 100_000:
        puntuacion += 0.5
        partes.append("importe relevante")

    return Resultado(True, round(puntuacion, 2), " · ".join(partes))


# --- Carga de perfiles -----------------------------------------------------


# --- Encaje -------------------------------------------------------------------------
#
# Cuánto se fía uno de una coincidencia. La puntuación no sirve para esto: suma por
# importe, por CPV y por número de términos, y «Diseño y desarrollo de acciones de
# formación en agroturismo» sacaba un 3,0, lo mismo que «Suscripción de un relay de
# correo». Lo que las separa es DÓNDE está la señal: en el primero, «formación» y «ciber»
# salen en algún módulo de la descripción; en el segundo, el título dice lo que es.
#
# - claro: el título nombra un término fuerte, o uno ambiguo con su contexto.
# - posible: hay un término fuerte pero fuera del título, o el título habla de seguridad y
#   lo ambiguo está en la descripción.
# - dudoso: solo términos ambiguos, y el título no habla de seguridad. Y las compras de
#   espacio en los medios: «inserción de publicidad en la radio para una campaña de
#   concienciación en ciberseguridad» lo dice todo en el título, y lo que compra son cuñas.

ENCAJE_CLARO, ENCAJE_POSIBLE, ENCAJE_DUDOSO = "claro", "posible", "dudoso"
ORDEN_ENCAJE = {ENCAJE_CLARO: 0, ENCAJE_POSIBLE: 1, ENCAJE_DUDOSO: 2}
# Las plataformas agregadas meten el objeto entero —párrafos— en el título. Solo cuenta el
# principio, que es lo que enseña la tarjeta: con el texto completo, un servicio de
# videoasistencia pasaba por claro.
LARGO_TITULO_ENCAJE = 220

_LISTA = r'((?:"[^"]*"(?:, )?)+)'
# Sobre el título normalizado: castellano, catalán y gallego.
_COMPRA_DE_MEDIOS = re.compile(
    r"\binserci(?:on|o) (?:de|d) ?(?:la )?(?:publici\w+|anunci\w+|cunas)|"
    r"\b(?:compra|contratacion) de espacios? (?:en|publicitari\w+)|\bcunas (?:de|en) radio")
_MOTIVO_FUERTES = re.compile(r"término fuerte: " + _LISTA)
_MOTIVO_AMBIGUOS = re.compile(r"término ambiguo con contexto: " + _LISTA)
_MOTIVO_CONTEXTO = re.compile(r"(?<!con )contexto: " + _LISTA)
_ENTRE_COMILLAS = re.compile(r'"([^"]*)"')
_PATRONES_ENCAJE: dict[str, re.Pattern | None] = {}


def encaje_de(objeto: str | None, motivo: str | None) -> str:
    """El encaje de una coincidencia, por su título y el `motivo` que dejó `evaluar`.

    Se lee el motivo y no se vuelven a evaluar los perfiles: es lo que decidió que entrara,
    y así no hace falta tener `perfiles.json` delante. Un motivo que no es de `evaluar`
    cuenta como claro: ante la duda, no se aparta nada.
    """
    def terminos(patron_motivo: re.Pattern) -> list[str]:
        return [t for m in patron_motivo.finditer(motivo or "")
                for t in _ENTRE_COMILLAS.findall(m.group(1))]

    titulo = normalizar(objeto or "")[:LARGO_TITULO_ENCAJE]

    def en_titulo(lista: list[str]) -> bool:
        for t in lista:
            if t not in _PATRONES_ENCAJE:
                _PATRONES_ENCAJE[t] = patron(t)
            if _PATRONES_ENCAJE[t] is not None and _PATRONES_ENCAJE[t].search(titulo):
                return True
        return False

    fuertes, ambiguos = terminos(_MOTIVO_FUERTES), terminos(_MOTIVO_AMBIGUOS)
    if not fuertes and not ambiguos:
        return ENCAJE_CLARO
    # Salvo que lo que se busque sea justo eso.
    if (_COMPRA_DE_MEDIOS.search(titulo)
            and not any(_COMPRA_DE_MEDIOS.search(t) for t in fuertes + ambiguos)):
        return ENCAJE_DUDOSO
    contexto = en_titulo(terminos(_MOTIVO_CONTEXTO))
    if en_titulo(fuertes) or (contexto and en_titulo(ambiguos)):
        return ENCAJE_CLARO
    return ENCAJE_POSIBLE if fuertes or contexto else ENCAJE_DUDOSO


def preparar_perfiles(ruta: Path | str | None = None) -> Path:
    """Se asegura de que exista el fichero de perfiles, creándolo del ejemplo.

    En una instalación recién descargada solo está `perfiles.ejemplo.json`, porque el
    de verdad no se versiona. Copiarlo aquí evita que la primera vez que alguien abre
    start.command lo reciba un error en la cara; a partir de ese momento el fichero es
    suyo y nadie lo vuelve a tocar.
    """
    ruta = Path(ruta) if ruta else PERFILES_POR_DEFECTO
    if ruta == PERFILES_POR_DEFECTO:
        # Antes que la plantilla: en una app repartida, quien no tiene términos empieza
        # con los del equipo, y quien no los ha tocado recibe los nuevos. Fuera de una app
        # empaquetada no hace nada (ver `perfiles_equipo`).
        from .perfiles_equipo import Sincronizador

        try:
            Sincronizador(perfiles=ruta).sincronizar()
        except OSError as exc:
            log.warning("No se pudo aplicar la lista de términos del equipo: %s", exc)
    if not ruta.exists() and ruta == PERFILES_POR_DEFECTO and PERFILES_EJEMPLO.exists():
        ruta.parent.mkdir(parents=True, exist_ok=True)
        ruta.write_text(PERFILES_EJEMPLO.read_text(encoding="utf-8"), encoding="utf-8")
        log.info("Creado %s a partir del ejemplo. Ajusta ahí tus términos de búsqueda.",
                 ruta.name)
    return ruta


def solo_activos(perfiles: list[Perfil]) -> list[Perfil]:
    """Los perfiles que de verdad se aplican. Uno desactivado es como si no estuviera.

    Está en una función y no repetido en cada sitio porque durante un tiempo no lo
    estuvo, y los dos caminos que aplican los perfiles decían cosas distintas:
    `cargar_perfiles` —lo que lee `radar.py match`— filtraba los inactivos, pero
    `validar_perfiles` —por donde pasa lo que se guarda desde la pestaña «Términos de
    búsqueda»— devuelve la lista entera, porque esa lista también es la que se escribe
    tal cual en el fichero. Resultado: quitar la marca «activo» en la pantalla no
    quitaba nada de la bandeja, y hacerlo a mano en `perfiles.json` sí.
    """
    return [p for p in perfiles if p.activo]


def cargar_perfiles(ruta: Path | str | None = None) -> list[Perfil]:
    ruta = preparar_perfiles(ruta)
    if not ruta.exists():
        raise FileNotFoundError(
            f"No existe {ruta}. Copia config/perfiles.ejemplo.json a config/perfiles.json."
        )
    datos = json.loads(ruta.read_text(encoding="utf-8"))
    if isinstance(datos, dict):
        datos = datos.get("perfiles", [])
    perfiles = [Perfil.desde_dict(d).preparar() for d in datos]
    activos = solo_activos(perfiles)
    if not activos:
        raise ValueError(f"Ningún perfil activo en {ruta}")
    return activos


def leer_fichero_perfiles(ruta: Path | str | None = None) -> dict:
    """Devuelve el JSON tal cual, incluida la ayuda, para poder editarlo y reescribirlo."""
    # También aquí: la pestaña de términos es lo primero que abre alguien que acaba de
    # descargar el programa, y en ese momento el fichero puede no existir todavía.
    ruta = preparar_perfiles(ruta)
    datos = json.loads(ruta.read_text(encoding="utf-8"))
    if isinstance(datos, list):
        datos = {"perfiles": datos}
    return datos


def validar_perfiles(perfiles_json: list[dict]) -> list[Perfil]:
    """Valida antes de escribir nada. Lanza ValueError con el motivo concreto."""
    if not isinstance(perfiles_json, list) or not perfiles_json:
        raise ValueError("Hace falta al menos un perfil.")

    nombres = set()
    validados = []
    for bruto in perfiles_json:
        if not isinstance(bruto, dict):
            raise ValueError("Cada perfil tiene que ser un objeto con sus campos.")
        perfil = Perfil.desde_dict(bruto)  # ya rechaza claves raras y falta de nombre
        if perfil.nombre in nombres:
            raise ValueError(f"Hay dos perfiles con el mismo nombre: «{perfil.nombre}».")
        nombres.add(perfil.nombre)
        if perfil.activo and not (perfil.terminos_fuertes or perfil.terminos_debiles):
            raise ValueError(
                f"El perfil «{perfil.nombre}» está activo pero no tiene ningún término: "
                "aceptaría o rechazaría todo."
            )
        if perfil.activo and perfil.terminos_debiles and not perfil.contexto_requerido:
            raise ValueError(
                f"El perfil «{perfil.nombre}» tiene términos ambiguos "
                f"({', '.join(perfil.terminos_debiles[:3])}) sin contexto requerido. "
                "Así entraría cualquier cosa que hable de formación o concienciación."
            )
        validados.append(perfil.preparar())

    if not any(p.activo for p in validados):
        raise ValueError("Ningún perfil está activo: la bandeja se quedaría vacía.")
    return validados


def avisos_perfiles(perfiles: list[Perfil]) -> list[str]:
    """Cosas que probablemente no quieres, pero que decides tú.

    No son errores y no bloquean el guardado: hay términos cortos perfectamente
    válidos («spf», «dkim»). Lo que sí conviene decir es que un término corto casa
    DENTRO de otras palabras: «ens» aparece en «defensa», «bienes» y «ensayo», y
    escribirlo con un espacio final («ens ») lo limita a la palabra suelta. La
    respuesta empírica la da la previsualización, que dice cuántas entran y salen.
    """
    avisos = []
    for perfil in solo_activos(perfiles):
        for lista, etiqueta in (
            ("terminos_fuertes", "fuerte"),
            ("terminos_debiles", "ambiguo"),
            ("contexto_requerido", "de contexto"),
        ):
            for termino in getattr(perfil, lista):
                limpio = termino.strip()
                if limpio and len(limpio) <= 3 and termino == limpio:
                    avisos.append(
                        f"«{perfil.nombre}»: el término {etiqueta} «{termino}» tiene "
                        f"{len(limpio)} letras y casará dentro de otras palabras. "
                        f"Si buscas la palabra suelta, escríbelo «{limpio} » con un "
                        "espacio al final."
                    )
    return avisos


def guardar_perfiles(perfiles_json: list[dict], ruta: Path | str | None = None) -> list[Perfil]:
    """Valida y escribe `perfiles.json`, guardando antes una copia del anterior.

    Se conserva el bloque `_ayuda` del fichero: son las tres lecciones que costaron
    encontrar (usar raíces, dejar las erratas tipo «phising», incluir el catalán) y
    perderlas al editar desde la pantalla sería un retroceso.
    """
    validados = validar_perfiles(perfiles_json)
    ruta = Path(ruta) if ruta else PERFILES_POR_DEFECTO

    documento = {}
    if ruta.exists():
        try:
            anterior = leer_fichero_perfiles(ruta)
            if "_ayuda" in anterior:
                documento["_ayuda"] = anterior["_ayuda"]
            # Copia de seguridad antes de sobrescribir.
            (ruta.parent / "perfiles.anterior.json").write_text(
                ruta.read_text(encoding="utf-8"), encoding="utf-8"
            )
        except (ValueError, OSError):
            pass

    documento["perfiles"] = perfiles_json
    # Se escribe a un temporal y se mueve: si falla a medias, el fichero bueno sigue.
    temporal = ruta.with_suffix(".json.tmp")
    temporal.write_text(
        json.dumps(documento, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    temporal.replace(ruta)
    return validados


def previsualizar(con, perfiles: list[Perfil]) -> dict:
    """Qué pasaría con estos perfiles, sin tocar la base.

    Cambiar un término a ciegas sobre más de cien mil registros es la forma más
    rápida de ensuciar la bandeja, así que primero se dice cuántas coincidencias
    habría y qué entra o sale.
    """
    # Lo que se enseña aquí tiene que ser lo que hará `reevaluar` al guardar. Contar
    # un perfil desactivado prometería coincidencias que el guardado retira acto
    # seguido, que es justo la duda que viene a resolver «Ver qué cambiaría».
    perfiles = solo_activos(perfiles)
    actuales = {
        f["licitacion_id"] for f in con.execute("SELECT DISTINCT licitacion_id FROM matches")
    }
    nuevas: set[int] = set()
    # Y por lo mismo se lee con la MISMA consulta que `reevaluar`, no con una copia. Aquí
    # había una propia que se quedó en `texto_norm` cuando `_SELECT_EVAL` pasó a
    # `texto_reglas_norm` (ver `VERSION_MATCHING`): la previsualización seguía dejando
    # que el nombre del órgano casara y la bandeja ya no. Sobre la base real, sin tocar
    # un solo término, decía «Pasarías de 537 a 664 (130 entran, 3 salen)»: entraban
    # obras del «Departament d'Educació i Formació Professional», que regalaba el
    # término ambiguo, y salía la herramienta DMARC de «Correos y Telégrafos», excluida
    # por el nombre de quien la compra. Con la consulta compartida dice 0 y 0.
    for fila in con.execute(_SELECT_EVAL):
        cpvs = (fila["cpv"] or "").split()
        for perfil in perfiles:
            if evaluar(perfil, fila["texto"], cpvs, fila["importe_referencia"],
                       fila["ccaa"], fila["fuente"], ya_normalizado=True).casa:
                nuevas.add(fila["id"])
                break

    entran, salen = nuevas - actuales, actuales - nuevas

    def muestra(ids):
        if not ids:
            return []
        marcas = ", ".join("?" * min(len(ids), 5))
        return [
            dict(f) for f in con.execute(
                f"SELECT id, objeto, organo FROM licitaciones WHERE id IN ({marcas})",
                list(ids)[:5],
            )
        ]

    return {
        "antes": len(actuales),
        "despues": len(nuevas),
        "entran": len(entran),
        "salen": len(salen),
        "muestra_entran": muestra(entran),
        "muestra_salen": muestra(salen),
        "avisos": avisos_perfiles(perfiles),
    }


def terminos_para_consultas(perfiles: list[Perfil]) -> tuple[list[str], list[str]]:
    """CPV y términos que se mandan a las fuentes que filtran en servidor.

    Lo que se pregunta al servidor NO es lo mismo que lo que se filtra en local, y
    el criterio se eligió midiendo contra TED:

    - mandar los términos débiles ("formacion", "email") -> 5.957 avisos
    - mandar además el contexto ("seguridad", "proteccion") -> 12.948 avisos
    - mandar solo términos discriminantes + CPV -> unos cientos

    Todos para quedarse en ~200 coincidencias reales. Por eso cada perfil declara
    `terminos_consulta`; si no lo hace, se usan sus `terminos_fuertes`. Los CPV van
    siempre, y son la red que recoge lo que el texto no delata.
    """
    cpv: list[str] = []
    terminos: list[str] = []
    # Un perfil desactivado tampoco se pregunta: lo que trajera se descartaría luego.
    for p in solo_activos(perfiles):
        for c in p.cpv_prefijos:
            if c not in cpv:
                cpv.append(c)
        for t in (p.terminos_consulta or p.terminos_fuertes):
            t = t.strip()
            if len(t) >= 4 and t not in terminos:
                terminos.append(t)
    return cpv, terminos


# --- Aplicación sobre la base ---------------------------------------------


# Se sube A MANO cuando cambia la LÓGICA de evaluación: `evaluar`, `patron`,
# `prefijo_cpv` o `_casan`. Sin esto la pasada incremental es una trampa: el día que
# `patron()` dejó de casar "formacion" dentro de "informacion" había que retirar 612 de
# 943 matches, y ni la huella de los perfiles ni la de ninguna ficha había cambiado, así
# que una reevaluación incremental habría dejado la bandeja mintiendo para siempre.
#
# La "2" es por dejar de casar el nombre del órgano: `_SELECT_EVAL` pasó de
# `texto_norm` a `texto_reglas_norm`. Mismo caso exacto que el de arriba —cambia lo que
# se evalúa sin que cambie ninguna huella— y había 125 matches que retirar.
#
# La "3" es por la sigla ENS: `texto_reglas_norm` lleva ahora «esquema nacional de
# seguridad» cuando el original dice «ENS» en mayúsculas (ver
# `model.componer_texto_reglas`), y las fichas cuyo texto cambió por eso no cambian de
# huella, así que solo una pasada completa las vuelve a mirar.
#
# La "4" es por los lotes que encajan (ver `_lotes_que_encajan`): las coincidencias de
# las licitaciones con varios lotes guardan cuál de ellos casa, y las que solo entraban
# por un lote pese a una exclusión en otro pasan a entrar.
VERSION_MATCHING = "4"

# Donde se anota con qué perfiles se evaluó la base la última vez. Mismo idioma de
# autocorrección que las VERSION_* de `db.py`.
CLAVE_HUELLA_PERFILES = "huella_perfiles"

# Los campos del perfil que deciden A QUIÉN casa. `terminos_consulta` queda fuera a
# propósito: solo cambia lo que se PREGUNTA a TED y a Cataluña, no la evaluación local
# (ver `terminos_para_consultas`), y meterlo obligaría a una pasada completa por tocar
# algo que no mueve ni un match.
#
# `activo` se queda aunque el retrato solo se haga con los perfiles activos —o sea,
# valga siempre True—: quitarlo cambiaría la huella de todas las instalaciones y les
# costaría una pasada completa de 39 s a cambio de nada.
CAMPOS_HUELLA_PERFIL = (
    "nombre", "activo", "cpv_prefijos", "terminos_fuertes", "terminos_debiles",
    "contexto_requerido", "excluir", "importe_minimo", "ccaa", "fuentes",
)

# Filas por `executemany`. No es un límite de SQLite: es para que un perfil demasiado
# amplio sobre cientos de miles de fichas no acumule millones de tuplas en memoria
# antes de escribir nada.
LOTE = 5_000

# Lo que se evalúa. Lo comparten `reevaluar` y `previsualizar`, y tiene que seguir así:
# si cada una leyera su texto, «Ver qué cambiaría» prometería una bandeja distinta de
# la que deja el botón de guardar.
_SELECT_EVAL = """SELECT id, COALESCE(texto_reglas_norm, '') AS texto, cpv,
                         importe_referencia, ccaa, fuente FROM licitaciones"""

# Escrito con `IS NOT` y no con `IS NULL OR !=` porque es el WHERE del índice parcial
# `idx_lic_pendientes` (db.py) y SQLite solo usa un índice parcial cuando la condición
# de la consulta coincide con la suya. Hay un test que lo fija con EXPLAIN QUERY PLAN.
_PENDIENTES = " WHERE huella_evaluada IS NOT huella"

# La página que lee `reevaluar`: por id y con tope, para poder confirmar entre una y otra.
_PAGINA_COMPLETA = _SELECT_EVAL + " WHERE id > ? ORDER BY id LIMIT ?"
_PAGINA_PENDIENTES = _SELECT_EVAL + _PENDIENTES + " AND id > ? ORDER BY id LIMIT ?"


def _paginas(con: sqlite3.Connection, completa: bool):
    """Las fichas a evaluar, de `LOTE` en `LOTE` y en orden de id.

    Por páginas y no con un único cursor abierto toda la pasada, porque se confirma tras
    cada lote (ver `reevaluar`). Un cursor a medio leer mantiene abierta la lectura y con
    ella la foto de la base del momento en que empezó; si mientras tanto otra conexión
    guarda una nota, la siguiente escritura de la pasada ya no puede hacerse sobre esa foto
    vieja y SQLite la rechaza en el acto con «database is locked», sin esperar. Leyendo
    cada página entera antes de escribir no queda ninguna lectura abierta.
    """
    sql = _PAGINA_COMPLETA if completa else _PAGINA_PENDIENTES
    ultimo = -1
    while True:
        filas = con.execute(sql, (ultimo, LOTE)).fetchall()
        if not filas:
            return
        yield filas
        ultimo = filas[-1]["id"]


def huella_perfiles(perfiles: list[Perfil]) -> str:
    """Retrato de los perfiles: si cambia, lo evaluado antes ya no vale.

    El orden de los términos SÍ cuenta, y no es un descuido: el motivo que se guarda en
    cada match cita los tres primeros, así que reordenarlos cambia lo que la bandeja
    explica en «Por qué ha entrado».
    """
    retrato = [
        {campo: getattr(perfil, campo) for campo in CAMPOS_HUELLA_PERFIL}
        for perfil in perfiles
    ]
    crudo = json.dumps(retrato, ensure_ascii=False, sort_keys=True) + f"|{VERSION_MATCHING}"
    return hashlib.sha256(crudo.encode("utf-8")).hexdigest()[:32]


def _volcar(con: sqlite3.Connection, altas: list[tuple], bajas: list[tuple]) -> None:
    """Escribe un lote de matches y retira otro. En bloque, no fila a fila.

    Antes se emitía un DELETE por cada ficha y cada perfil que no casaba: sobre la base
    real son 673.755 × 4 = 2,7 millones de sentencias contra una tabla de 3.705 filas,
    casi todas para borrar algo que no existía.
    """
    if altas:
        con.executemany(
            """INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(licitacion_id, perfil) DO UPDATE SET
                 puntuacion = excluded.puntuacion,
                 motivo = excluded.motivo,
                 lotes = NULL,
                 importe_lotes = NULL""",
            altas,
        )
        altas.clear()
    if bajas:
        # Se retira el match, pero el triaje humano de esa licitación se conserva.
        con.executemany(
            "DELETE FROM matches WHERE licitacion_id = ? AND perfil = ?", bajas
        )
        bajas.clear()


def _limpiar_huerfanos(con: sqlite3.Connection, nombres: set[str]) -> int:
    """Borra de una vez los matches de los perfiles que ya no se aplican.

    Los que se han borrado del fichero, los que se han renombrado y los que están
    desactivados: para la bandeja los tres son lo mismo, un perfil que ya no está.
    """
    existentes = {r[0] for r in con.execute("SELECT DISTINCT perfil FROM matches")}
    huerfanos = sorted(existentes - nombres)
    if not huerfanos:
        return 0
    marcas = ", ".join("?" * len(huerfanos))
    cur = con.execute(f"DELETE FROM matches WHERE perfil IN ({marcas})", huerfanos)
    return cur.rowcount


def _marcar_evaluadas(con: sqlite3.Connection) -> int:
    """Alinea `huella_evaluada` con `huella` en todo lo que se acaba de evaluar.

    Por tramos y con commit en cada uno, no con un UPDATE global: la primera pasada
    después de actualizar marca las 673.755 filas y, como SQLite reescribe la fila
    entera (~1 kB de media), eso serían unos 700 MB de WAL en una sola transacción.
    """
    total = 0
    while True:
        cur = con.execute(
            "UPDATE licitaciones SET huella_evaluada = huella WHERE id IN ("
            f"  SELECT id FROM licitaciones{_PENDIENTES} LIMIT ?)",
            (LOTE,),
        )
        con.commit()
        if not cur.rowcount:
            return total
        total += cur.rowcount


def _a_numero(valor) -> float | None:
    try:
        return float(valor) if valor not in (None, "") else None
    except (TypeError, ValueError):
        return None


def lotes_que_casan(perfil: Perfil, objeto: str | None, lotes: list[dict], cpvs: list[str],
                    ccaa: str | None, fuente: str | None) -> list[tuple[dict, Resultado]]:
    """Los lotes que casan con el perfil, cada uno con el título de la licitación delante.

    Con el título porque es lo que da el contexto: «Lote 3: Concienciación» de un
    contrato de «Servicios de ciberseguridad». Si el título casa solo, casan todos los
    lotes, y eso quiere decir que encaja la licitación entera, no un lote.
    """
    salida = []
    for lote in lotes:
        texto = " \n".join(t for t in (lote.get("nombre"), lote.get("descripcion")) if t)
        if not texto:
            continue
        res = evaluar(perfil, normalizar(componer_texto_reglas(objeto, texto, None)),
                      lote.get("cpv") or cpvs, _a_numero(lote.get("importe")), ccaa, fuente,
                      ya_normalizado=True)
        if res.casa:
            salida.append((lote, res))
    return salida


def _lotes_que_encajan(con: sqlite3.Connection, candidatos: dict[int, list],
                       existentes: set, stats: dict, momento: str) -> None:
    """Apunta en cada coincidencia de una licitación con varios lotes cuál de ellos casa.

    Un contrato de 2,1 M€ con doce lotes entraba en la bandeja por el texto de todos
    juntos y se ordenaba y filtraba por los 2,1 M€, cuando lo que interesa es el lote 3
    de 85.000 €. Ahora la coincidencia guarda los lotes que casan (`lotes`, JSON) y lo
    que suman (`importe_lotes`), que es lo que usan la ordenación y los filtros de
    importe de la Bandeja; la tarjeta sigue siendo la licitación entera.

    Solo cuando casan algunos lotes y no todos: si casan todos, encaja la licitación.
    Y lo que se había descartado por una exclusión entra si un lote casa limpio: la
    exclusión era de otro lote («… Lote 5: obras de adecuación»).

    Va después de la pasada y no dentro: leer `raw` (75 MB) para todas las fichas
    costaría más que toda la evaluación, y aquí solo llegan unos cientos.
    """
    ids = list(candidatos)
    actualizar: list[tuple] = []
    nuevas: list[tuple] = []
    for i in range(0, len(ids), 500):
        trozo = ids[i:i + 500]
        filas = con.execute(
            f"""SELECT id, objeto, raw, cpv, ccaa, fuente FROM licitaciones
                 WHERE id IN ({", ".join("?" * len(trozo))})
                   AND json_array_length(raw, '$.lotes') > 1""", trozo).fetchall()
        for fila in filas:
            try:
                lotes = json.loads(fila["raw"])["lotes"]
            except (ValueError, KeyError, TypeError):
                continue
            cpvs = (fila["cpv"] or "").split()
            for perfil, casa_entera in candidatos[fila["id"]]:
                casan = lotes_que_casan(perfil, fila["objeto"], lotes, cpvs, fila["ccaa"],
                                        fila["fuente"])
                if not casan or len(casan) >= len(lotes):
                    continue
                resumen = [{"lote": l.get("lote"), "nombre": l.get("nombre"),
                            "importe": _a_numero(l.get("importe"))} for l, _ in casan]
                importes = [r["importe"] for r in resumen]
                importe = sum(importes) if all(v is not None for v in importes) else None
                texto = json.dumps(resumen, ensure_ascii=False)
                par = (fila["id"], perfil.nombre)
                if casa_entera:
                    actualizar.append((texto, importe, *par))
                    continue
                mejor = max(casan, key=lambda x: x[1].puntuacion)
                nuevas.append((*par, mejor[1].puntuacion,
                               f"lote {mejor[0].get('lote')}: {mejor[1].motivo}",
                               momento, texto, importe))
                if par in existentes:
                    stats["retirados"] -= 1
                    stats["actualizados"] += 1
                else:
                    stats["creados"] += 1
    if actualizar:
        con.executemany("UPDATE matches SET lotes = ?, importe_lotes = ?"
                        " WHERE licitacion_id = ? AND perfil = ?", actualizar)
    if not nuevas:
        return
    con.executemany(
        """INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en,
                                lotes, importe_lotes)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(licitacion_id, perfil) DO UPDATE SET
             puntuacion = excluded.puntuacion, motivo = excluded.motivo,
             lotes = excluded.lotes, importe_lotes = excluded.importe_lotes""", nuevas)


def reevaluar(con: sqlite3.Connection, perfiles: list[Perfil], *,
              incremental: bool = False) -> dict:
    """Aplica los perfiles a la base y actualiza la tabla `matches`.

    Se ejecuta en Python en lugar de con FTS5 MATCH porque las reglas son
    condicionales (fuerte / débil+contexto / exclusiones / umbral de importe) y
    eso no se expresa en una consulta FTS sin volverla ilegible. FTS5 se sigue
    usando para la caja de búsqueda libre de la bandeja, que sí es un MATCH.

    `incremental` evalúa solo lo nuevo o lo que ha cambiado de verdad, que es lo que
    necesita la ingesta de cada mañana: sobre la base real, evaluarlo todo son 39 s de
    Python para acabar reescribiendo los mismos matches. La petición se ignora —y se
    hace la pasada completa igualmente— cuando los perfiles no son los mismos con los
    que se evaluó la última vez; de eso se encarga la huella, y sin ella «he cambiado
    un término y la bandeja no se ha movido» sería el comportamiento normal.

    Los perfiles desactivados no se evalúan, y sus coincidencias se retiran igual que
    las de un perfil borrado.
    """
    # Aquí se filtra, y no en quien llama, porque `reevaluar` es lo único por lo que
    # pasan los dos caminos: `radar.py match`, que carga con `cargar_perfiles`, y el
    # botón «Guardar» de la pestaña de términos, que valida con `validar_perfiles` y
    # necesita conservar los inactivos para volver a escribirlos en el fichero. Un
    # perfil desactivado se va por el camino de los huérfanos: al no estar en
    # `nombres`, sus matches los retira `_limpiar_huerfanos`.
    #
    # La huella se calcula sobre los activos, que son los que de verdad se han
    # aplicado. Así, borrar del fichero un perfil que ya estaba desactivado no obliga
    # a otra pasada completa que no cambiaría ni un match.
    perfiles = solo_activos(perfiles)
    huella = huella_perfiles(perfiles)
    guardada = leer_preferencia(con, CLAVE_HUELLA_PERFILES)
    motivo = None
    if incremental and guardada != huella:
        motivo = ("los perfiles han cambiado" if guardada
                  else "no había constancia de con qué perfiles se evaluó")
        incremental = False

    momento = ahora()
    nombres = {p.nombre for p in perfiles}
    # Los pares que ya están en `matches`: son unos miles y caben de sobra en memoria.
    # Tenerlos aquí es lo que permite borrar solo lo que de verdad hay que retirar.
    existentes = {
        (f["licitacion_id"], f["perfil"])
        for f in con.execute("SELECT licitacion_id, perfil FROM matches")
    }

    stats = {"evaluadas": 0, "completa": not incremental, "motivo": motivo,
             "creados": 0, "actualizados": 0, "retirados": 0, "huerfanos": 0}
    altas: list[tuple] = []
    bajas: list[tuple] = []
    por_lotes: dict[int, list] = {}

    # Las temáticas viajan en la misma pasada: es la que sabe qué fichas son nuevas o
    # han cambiado de verdad, y leer la tabla dos veces costaría el doble para lo mismo.
    # Una pasada completa reescribe todas, así que de paso las deja con las reglas de
    # esta versión (ver `categorias.VERSION_CATEGORIAS`).
    #
    # Se reescriben lote a lote —borrar las de esas fichas y volver a escribirlas— y se
    # confirma tras cada lote, también en la pasada completa. Antes la completa empezaba
    # con un `DELETE FROM categorias` y no confirmaba hasta el final: ~40 s con la
    # escritura tomada, más que los 30 s que espera cualquier otra conexión, así que
    # guardar una nota o un triaje mientras tanto acababa en «database is locked». Así
    # cada ficha tiene en todo momento sus temáticas viejas o las nuevas, nunca ninguna.
    from . import categorias
    temas: list[tuple[int, str]] = []
    reclasificar: list[int] = []
    # Si TODO está pendiente —una base recién creada—, la pasada incremental también lo
    # clasifica todo, y hay que apuntarlo: si no, la primera carga acabaría con otra
    # pasada completa de temáticas que no cambiaría nada. En una base con historia la
    # consulta encuentra una fila evaluada a la primera.
    todo_pendiente = stats["completa"] or con.execute(
        "SELECT 1 FROM licitaciones WHERE huella_evaluada IS huella LIMIT 1"
    ).fetchone() is None

    progreso.fuente("evaluando perfiles")
    progreso.fase("aplicando reglas")
    for pagina in _paginas(con, stats["completa"]):
        for fila in pagina:
            stats["evaluadas"] += 1
            progreso.fichas(stats["evaluadas"])
            cpvs = (fila["cpv"] or "").split()
            reclasificar.append(fila["id"])
            temas.extend((fila["id"], c)
                         for c in categorias.clasificar_ficha(fila["texto"], cpvs))
            for perfil in perfiles:
                res = evaluar(
                    perfil, fila["texto"], cpvs,
                    fila["importe_referencia"], fila["ccaa"], fila["fuente"],
                    ya_normalizado=True,
                )
                par = (fila["id"], perfil.nombre)
                # Los lotes solo los publica PLACSP en una sola fila (Cataluña da una fila
                # por lote). Lo excluido entra también: la exclusión puede venir de otro
                # lote.
                if ((res.casa or res.motivo.startswith("excluido"))
                        and (fila["fuente"] or "").startswith("placsp")):
                    por_lotes.setdefault(fila["id"], []).append((perfil, res.casa))
                if res.casa:
                    altas.append((*par, res.puntuacion, res.motivo, momento))
                    if par in existentes:
                        stats["actualizados"] += 1
                    else:
                        stats["creados"] += 1
                elif par in existentes:
                    bajas.append(par)
                    stats["retirados"] += 1
        _volcar(con, altas, bajas)
        categorias.borrar(con, reclasificar)
        categorias.escribir(con, temas)
        reclasificar.clear()
        temas.clear()
        con.commit()
    _lotes_que_encajan(con, por_lotes, existentes, stats, momento)
    if todo_pendiente:
        escribir_preferencia(con, categorias.CLAVE_VERSION, categorias.VERSION_CATEGORIAS)

    stats["huerfanos"] = _limpiar_huerfanos(con, nombres)
    con.commit()
    _marcar_evaluadas(con)
    escribir_preferencia(con, CLAVE_HUELLA_PERFILES, huella)
    con.commit()

    # El total de la tabla, no lo escrito en esta pasada: con pasadas parciales son
    # cifras distintas, y la que se enseña —en la terminal y en «Guardado · N
    # coincidencias»— tiene que ser cuántas coincidencias hay, no cuántas se han tocado.
    stats["matches"] = con.execute("SELECT COUNT(*) FROM matches").fetchone()[0]
    stats["por_perfil"] = {
        f["perfil"]: f["total"]
        for f in con.execute(
            "SELECT perfil, COUNT(*) AS total FROM matches GROUP BY perfil"
        )
    }
    return stats
