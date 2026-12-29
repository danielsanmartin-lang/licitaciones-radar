"""Modelo normalizado de una licitación, común a todas las fuentes.

Cada conector traduce su formato nativo (ATOM CODICE, JSON de TED, Socrata) a esta
misma forma. Los campos son los que un comercial necesita para decidir en diez
segundos si merece la pena, más lo necesario para detectar cambios de estado.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass, field, asdict
from datetime import date, datetime

# Estados normalizados. Cada fuente tiene su propia nomenclatura; se mapean a estos.
ESTADO_PREVIO = "previo"          # anuncio previo / consulta preliminar de mercado
ESTADO_PUBLICADA = "publicada"    # en plazo o pendiente de resolver
ESTADO_EVALUACION = "evaluacion"  # cerrado el plazo, en valoración
ESTADO_ADJUDICADA = "adjudicada"
ESTADO_FORMALIZADA = "formalizada"
ESTADO_RESUELTA = "resuelta"      # desierta, renuncia, desistimiento
ESTADO_ANULADA = "anulada"
ESTADO_DESCONOCIDO = "desconocido"

ESTADOS_VIVOS = {ESTADO_PREVIO, ESTADO_PUBLICADA, ESTADO_EVALUACION}


def _texto(valor) -> str | None:
    if valor is None:
        return None
    s = re.sub(r"\s+", " ", str(valor)).strip()
    return s or None


def _fecha_iso(valor) -> str | None:
    """Normaliza a ISO-8601. Acepta date, datetime y las variantes de las fuentes."""
    if valor is None or valor == "":
        return None
    if isinstance(valor, datetime):
        return valor.isoformat()
    if isinstance(valor, date):
        return valor.isoformat()
    s = str(valor).strip()
    if not s:
        return None
    # Socrata: 2026-03-13T13:00:00.000 · TED/CODICE: 2026-03-13T13:00:00+01:00
    s = s.replace("Z", "+00:00")
    for patron in (
        "%Y-%m-%dT%H:%M:%S.%f",
        "%Y-%m-%dT%H:%M:%S%z",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d",
        "%d/%m/%Y",
    ):
        try:
            return datetime.strptime(s, patron).isoformat()
        except ValueError:
            continue
    try:  # último recurso: el parser flexible de la stdlib
        return datetime.fromisoformat(s).isoformat()
    except ValueError:
        return None


def normalizar(texto: str | None) -> str:
    """Minúsculas sin acentos, para que 'concienciación' == 'concienciacion'.

    Vive aquí, y no en el motor de reglas, porque el resultado se guarda con cada
    licitación: normalizar sobre la marcha costaba 8,7 segundos por cada evaluación
    de los perfiles sobre 127.000 registros, y era el 100% del tiempo.
    """
    if not texto:
        return ""
    descompuesto = unicodedata.normalize("NFD", texto.lower())
    sin_acentos = "".join(c for c in descompuesto if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", sin_acentos)


# La sigla del Esquema Nacional de Seguridad, como palabra suelta y EN MAYÚSCULAS.
_SIGLA_ENS = re.compile(r"(?<![^\W\d_])ENS(?![^\W\d_])")
# Las mayúsculas que no son el Esquema: el código de centro educativo de la Generalitat
# («Codi ENS: 03784») y entes catalanes con nombre en mayúsculas («L'ENS D'ABASTAMENT»,
# «L'ENS DE GESTIÓ URBANÍSTICA»). Medido sobre la base real: de 457 fichas con «ENS» en
# mayúsculas, estas eran las únicas que no hablaban del Esquema.
_ENS_DELANTE_NO = re.compile(r"codi\s*$", re.IGNORECASE)
_ENS_DETRAS_NO = re.compile(r"\s+(d['’]|de\s+gesti)", re.IGNORECASE)
EXPANSION_ENS = "esquema nacional de seguridad"


def recortar(texto: str | None, largo: int) -> str:
    """El texto en `largo` caracteres como mucho, por una palabra entera y con «…» si se
    ha cortado. Lo mismo que `recortar` de la interfaz."""
    texto = " ".join((texto or "").split())
    if len(texto) <= largo:
        return texto
    return re.sub(r"\s+\S*$", "", texto[:largo]) + "…"


def menciona_sigla_ens(texto: str | None) -> bool:
    """Si el texto habla del Esquema Nacional de Seguridad por su sigla.

    En catalán «ens» es «ente» («l'Ens d'Abastament d'Aigua Ter-Llobregat», «els ens
    locals») y también «nos», así que buscar «ens » sobre el texto normalizado —en
    minúsculas— metía en la bandeja formación general de entes catalanes: 37 fichas de
    la base real entraban solo por eso. La sigla se escribe en mayúsculas y el pronombre
    y el sustantivo no, así que se mira en el texto ORIGINAL, antes de normalizar.
    """
    if not texto or "ENS" not in texto:
        return False
    for m in _SIGLA_ENS.finditer(texto):
        if _ENS_DELANTE_NO.search(texto[max(0, m.start() - 8):m.start()]):
            continue
        if _ENS_DETRAS_NO.match(texto, m.end()):
            continue
        return True
    return False


def componer_texto_reglas(objeto: str | None, descripcion: str | None,
                          lote_desc: str | None) -> str:
    """El texto sobre el que corren las reglas (ver `Licitacion.texto_reglas`).

    Si menciona la sigla ENS se le añade su nombre completo, que es lo que buscan los
    perfiles: el motor trabaja sobre minúsculas y ahí la sigla ya no se distingue del
    «ens» catalán. Vive fuera de la clase porque `db.rellenar_texto_reglas` lo recompone
    desde las columnas de la base y tiene que salir idéntico.
    """
    texto = " \n".join(p for p in (objeto, descripcion, lote_desc) if p)
    if menciona_sigla_ens(texto):
        texto += f" \n{EXPANSION_ENS}"
    return texto


# Sistemas dinámicos de adquisición (SDA). Un SDA no es un pliego con plazo: es una lista
# abierta de proveedores homologados a la que se puede pedir entrar mientras esté vigente,
# y PLACSP publica esa vigencia en el mismo campo que el fin de plazo. Sin distinguirlo,
# la Bandeja enseñaba «cierra dentro de 543 días» como si fuera un concurso.
#
# La señal buena es el «sistema de contratación» de PLACSP (`ContractingSystemCode` 2,
# ver `sources/placsp.py`), pero las fichas guardadas antes no lo traen y las otras
# fuentes no lo publican. Para esas, el título, y solo si EMPIEZA por el SDA: «SDA de
# servicios TIC», «Establecimiento de un sistema dinámico de adquisición para…». Los
# contratos basados en un SDA también lo nombran, pero detrás de lo que compran
# («Suministro de sillas … (SDA Suministros, categoría 6ª)») o con «derivado»,
# «específico» o «basado» delante, y esos sí tienen un plazo de verdad. Medido sobre la
# base real: mirar la descripción, o el SDA en cualquier parte del título, marcaba como
# SDA cientos de contratos basados.
_SDA_SIGLA = re.compile(r"\bsdas?\b")
_SDA_TEXTO = re.compile(r"\bsistemas? dinamic(?:o|os|s)? d(?:e |'|’| )?\s*adquisici")
# Lo único que puede ir delante: verbos de crear el sistema, artículos y el código del
# expediente («E2546:», «2025/14 -»).
_SDA_DELANTE = frozenset("""
    establecimiento implantacion implementacion creacion constitucion puesta en marcha
    tramitacion y ejecucion licitacion convocatoria procedimiento de para la el un una
    del al nuevo nueva establiment implantacio creacio constitucio nou nova licitacio
    convocatoria procediment per d l els les dels
""".split())


# Lo que delata un contrato basado aunque el título empiece por el SDA: «SDA Servicios
# (Categoría 2ª): Trabajos de impresión», «sda 0332/2026 Contratación específica…».
_SDA_BASADO = re.compile(r"\b(especific|derivad|derivat|basad|basat)|\bcategoria \d")
# Un SDA admite solicitudes durante años; un contrato basado, unas semanas. Con menos
# margen que esto entre publicación y fin de plazo, el título solo no basta.
DIAS_MINIMOS_SDA = 90
# Cuántos caracteres detrás del SDA se mira si dice «específico», «categoría 2»…
VENTANA_BASADO_SDA = 40
# Con un año o más de plazo, basta con que el título nombre el SDA en cualquier sitio:
# «Suministro de material de red… mediante un sistema dinámico de adquisición». Ningún
# contrato basado admite ofertas durante un año. Medido sobre la base real: 239 fichas más
# (los vigentes pasan de 532 a 697 expedientes), ninguna de las que PLACSP marca como
# basadas llega a ese margen, y por debajo de él la regla no aportaba nada fiable.
DIAS_SDA_SEGURO = 365
_SDA_NOMBRADO = re.compile(r"\bsistemas? (?:de )?(?:adquisicion )?dinami")
_SDA_SIGLA_MAYUSCULAS = re.compile(r"\bSDAs?\b")


def parece_sda(objeto: str | None, procedimiento: str | None = None,
               publicacion: str | None = None, limite: str | None = None) -> bool:
    """Si el título dice que la ficha ES un sistema dinámico de adquisición."""
    if not objeto:
        return False
    if procedimiento and "basado" in normalizar(procedimiento):
        return False
    margen = None
    if publicacion and limite:
        try:
            margen = (datetime.fromisoformat(limite[:10])
                      - datetime.fromisoformat(publicacion[:10])).days
        except ValueError:
            margen = None
        if margen is not None and margen < DIAS_MINIMOS_SDA:
            return False
    norm = normalizar(objeto)
    if (margen is not None and margen >= DIAS_SDA_SEGURO
            and (_SDA_NOMBRADO.search(norm) or _SDA_SIGLA_MAYUSCULAS.search(objeto))):
        return True
    m = _SDA_TEXTO.search(norm)
    if "SDA" in objeto:
        sigla = _SDA_SIGLA.search(norm)
        if sigla and (m is None or sigla.start() < m.start()):
            m = sigla
    if m is None:
        return False
    # Lo de «basado» solo cerca del SDA: el propio SDA puede acabar explicando que de él
    # saldrán «contrataciones derivadas» o «necesidades formativas específicas».
    if _SDA_BASADO.search(norm[:m.end() + VENTANA_BASADO_SDA]):
        return False
    delante = re.findall(r"[a-z0-9]+", norm[:m.start()])
    return all(p in _SDA_DELANTE or any(c.isdigit() for c in p) for p in delante)


def titulo_util_ted(titulo: str | None) -> str:
    """Quita el prefijo genérico de los títulos de TED.

    TED titula «España – <etiqueta del CPV> – <título real>», y los dos primeros
    tramos son idénticos en cientos de anuncios. Usar el título completo para
    agrupar fusionaba licitaciones que no tienen nada que ver: se midieron 247
    grupos con objetos distintos metidos en el mismo saco, lo que **ocultaba**
    licitaciones de la bandeja. Peor que un duplicado.
    """
    if not titulo:
        return ""
    tramos = [t.strip() for t in re.split(r"\s+[–—-]\s+", titulo) if t.strip()]
    if len(tramos) >= 3:
        return " ".join(tramos[2:])
    if len(tramos) == 2:
        return tramos[1]
    return titulo.strip()


def duracion_a_meses(valor, unidad: str | None) -> float | None:
    """Convierte una duración a meses. La unidad NO es opcional interpretarla.

    PLACSP usa `unitCode` con `MON`, `DAY` y `ANN`; TED usa `MONTH` y `YEAR`. Un «48»
    sin mirar la unidad son cuatro años o mes y medio, así que si la unidad no se
    reconoce se asume meses —de largo la más frecuente— y nunca días.
    """
    if valor in (None, ""):
        return None
    try:
        n = float(str(valor).strip().replace(",", "."))
    except ValueError:
        return None
    if n <= 0:
        return None
    u = (unidad or "").strip().upper()
    if u in ("DAY", "DAYS", "D", "DIA", "DIAS"):
        return round(n / 30.44, 2)
    if u in ("ANN", "YEAR", "YEARS", "Y", "A", "ANIO", "ANIOS"):
        return n * 12
    if u in ("WEE", "WEEK", "WEEKS", "W"):
        return round(n / 4.35, 2)
    return n  # MON / MONTH / desconocida


def _sumar_meses(fecha_iso: str | None, meses: float | None) -> str | None:
    if not fecha_iso or not meses:
        return None
    try:
        base = datetime.fromisoformat(fecha_iso).date()
    except ValueError:
        try:
            base = date.fromisoformat(fecha_iso[:10])
        except ValueError:
            return None
    total = base.month - 1 + int(round(meses))
    anio = base.year + total // 12
    # Hay pliegos con duraciones imposibles (120.000 meses, una errata de unidades): sin
    # esto, `date()` revienta y la ficha entera se daba por ilegible y no se guardaba.
    if not 1 <= anio <= 9999:
        return None
    mes = total % 12 + 1
    dia = min(base.day, [31, 29 if anio % 4 == 0 and (anio % 100 != 0 or anio % 400 == 0)
                         else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mes - 1])
    return date(anio, mes, dia).isoformat()


# De dónde sale la fecha de fin que usa Vencimientos, de más a menos fiable.
# «publicada» no se guarda: es la de `fecha_fin_prevista`, y las consultas la nombran así.
ORIGEN_FIN_PUBLICADA = "publicada"    # la fuente la da, o adjudicación/inicio + duración
ORIGEN_FIN_ESTIMADA = "estimada"      # formalización o anuncio de adjudicación + duración
ORIGEN_FIN_APROXIMADA = "aproximada"  # publicación de la licitación + duración
# Lo que se deriva de otros campos o solo sirve para estimar la fecha de fin. Fuera de la
# huella: si entrara, la primera vez que se volviera a ver cada licitación pasaría a
# «actualizada» y se re-evaluarían cientos de miles de filas por un dato que no cambia
# nada de lo que se avisa.
CAMPOS_FUERA_DE_HUELLA = frozenset({
    "fecha_formalizacion", "fecha_anuncio_adjudicacion",
    "fecha_fin_estimada", "fin_origen", "fin_base",
    # Si es un sistema dinámico de adquisición: un dato nuevo que no cambia la licitación.
    "sda",
    # Datos enriquecidos de PLACSP (criterios, competencia, NIF ganador, contacto,
    # prórrogas, jerarquía administrativa y documentos nombrados). Fuera de la huella
    # para poder rellenarlos en lo ya guardado sin disparar reevaluaciones ni versiones.
    "peso_precio", "peso_tecnico", "peso_subjetivo",
    "num_ofertas", "oferta_mas_baja", "oferta_mas_alta",
    "ofertas_pyme", "adjudicatario_pyme",
    "nif_adjudicatario",
    "organo_telefono", "organo_email", "organo_web", "organo_perfil_url",
    "prorroga_texto", "prorroga_meses",
    "nivel_admin", "organo_padre", "dir3",
    "documentos",
})


_RE_PRORROGA_NO = re.compile(
    r"^\s*(?:no\b|ningun[ao]?\b|no\s+procede|no\s+se\s+prev|sin\s+pr[oó]rroga|0\s*(?:mes|a[ñn]o))",
    re.IGNORECASE,
)
_RE_PRORROGA_ANIOS = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:a[ñn]os?|anys?)\b", re.IGNORECASE)
_RE_PRORROGA_MESES = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:mes(?:es|os)?)\b", re.IGNORECASE)
_RE_PRORROGA_DIAS = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:d[ií]as?|dies)\b", re.IGNORECASE)


def parsear_prorroga(texto: str | None) -> tuple[str | None, float | None]:
    """Limpia el texto de prórroga y extrae los meses máximos si aparecen.

    Descarta respuestas negativas («No», «No procede», «No se prevén prórrogas»).
    """
    limpio = _texto(texto)
    if not limpio or _RE_PRORROGA_NO.search(limpio):
        return None, None
    meses: float | None = None
    anios = [float(x.replace(",", ".")) for x in _RE_PRORROGA_ANIOS.findall(limpio)]
    ms = [float(x.replace(",", ".")) for x in _RE_PRORROGA_MESES.findall(limpio)]
    ds = [float(x.replace(",", ".")) for x in _RE_PRORROGA_DIAS.findall(limpio)]
    if anios or ms:
        # Ej. «1 año y 6 meses» o «máximo de 24 meses (2 años)» -> si ambos aparecen
        # con el mismo equivalente, no los sumamos dos veces; si son distintos y razonables
        # tomamos el mayor o la suma cuando hay «y».
        a_m = max(anios) * 12 if anios else 0.0
        m_m = max(ms) if ms else 0.0
        if anios and ms and re.search(r"a[ñn]os?\s+y\s+\d+\s*mes", limpio, re.IGNORECASE):
            meses = round(a_m + m_m, 2)
        else:
            meses = round(max(a_m, m_m), 2)
    elif ds:
        meses = round(max(ds) / 30.44, 2)
    if meses is not None and (meses <= 0 or meses > 600):
        meses = None
    return limpio, meses


def fin_estimado(fin_prevista: str | None, duracion_meses: float | None,
                 formalizacion: str | None, anuncio_adjudicacion: str | None,
                 publicacion: str | None, adjudicatario: str | None
                 ) -> tuple[str | None, str | None, str | None]:
    """La fecha de fin estimada: (fecha, origen, base), o tres None si no hace falta o no
    se puede.

    Solo cuando no hay `fecha_fin_prevista` —publicada, o adjudicación/inicio más
    duración—: entonces se estima a partir de la duración y, por este orden, la
    formalización del contrato, el anuncio de adjudicación o, como último recurso y SOLO
    si ya hay adjudicatario, la publicación de la licitación. Esta última se adelanta a la
    real lo que tarde la adjudicación (meses), que en prospección es el lado bueno del
    error: se llama antes de tiempo, no tarde. La base va con su nombre delante
    («formalizacion:2025-12-31») para poder explicarlo en la tarjeta.
    """
    if fin_prevista or not duracion_meses:
        return None, None, None
    candidatas = (
        ("formalizacion", formalizacion, ORIGEN_FIN_ESTIMADA),
        ("anuncio_adjudicacion", anuncio_adjudicacion, ORIGEN_FIN_ESTIMADA),
        ("publicacion", publicacion if adjudicatario else None, ORIGEN_FIN_APROXIMADA),
    )
    for nombre, base, origen in candidatas:
        fin = _sumar_meses(base, duracion_meses)
        if fin:
            return fin, origen, f"{nombre}:{base[:10]}"
    return None, None, None


def _importe(valor) -> float | None:
    if valor is None or valor == "":
        return None
    if isinstance(valor, (int, float)):
        return float(valor)
    s = str(valor).strip().replace("€", "").replace(" ", "")
    if not s:
        return None
    # "1.234.567,89" (es) frente a "1234567.89" (fuentes en formato máquina)
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def normalizar_cpv(valor) -> list[str]:
    """Devuelve códigos CPV de 8 dígitos, sin el dígito de control tras el guion."""
    if not valor:
        return []
    bruto = valor if isinstance(valor, (list, tuple, set)) else re.split(r"[;,\s|]+", str(valor))
    salida: list[str] = []
    for item in bruto:
        if not item:
            continue
        m = re.search(r"(\d{8})", str(item))
        if m and m.group(1) not in salida:
            salida.append(m.group(1))
    return salida


@dataclass
class Licitacion:
    """Una licitación (o un lote de una licitación) ya normalizada."""

    fuente: str
    id_externo: str

    expediente: str | None = None
    organo: str | None = None
    nif_organo: str | None = None
    objeto: str | None = None
    descripcion: str | None = None
    cpv: list[str] = field(default_factory=list)

    importe_sin_iva: float | None = None
    valor_estimado: float | None = None
    procedimiento: str | None = None
    tipo_contrato: str | None = None
    estado: str = ESTADO_DESCONOCIDO
    estado_origen: str | None = None

    fecha_publicacion: str | None = None
    fecha_limite_presentacion: str | None = None
    fecha_actualizacion: str | None = None

    nuts: str | None = None
    lugar: str | None = None
    ccaa: str | None = None

    url_detalle: str | None = None
    urls_pliegos: list[str] = field(default_factory=list)

    lote_num: str | None = None
    lote_desc: str | None = None

    adjudicatario: str | None = None
    importe_adjudicacion: float | None = None
    fecha_adjudicacion: str | None = None

    # Para saber cuándo vence el contrato del incumbente y llegar antes de que se
    # renueve. `fecha_fin_prevista` queda a None si no hay forma de saberlo: más vale
    # no tener el dato que tener uno inventado sobre el que llamar a un cliente.
    duracion_meses: float | None = None
    fecha_inicio_ejecucion: str | None = None
    fecha_fin_prevista: str | None = None
    clave_grupo: str | None = None

    # Cuando la fuente no da con qué calcular `fecha_fin_prevista` —el feed de
    # plataformas agregadas de PLACSP no publica NUNCA la fecha de adjudicación—, estas
    # dos fechas permiten estimarla: la de formalización del contrato y la de
    # publicación del anuncio de adjudicación.
    fecha_formalizacion: str | None = None
    fecha_anuncio_adjudicacion: str | None = None
    # La fecha estimada, solo cuando no hay `fecha_fin_prevista`, que no cambia de
    # significado: va aparte para que una fecha estimada nunca pase por publicada.
    # `fin_origen` es ORIGEN_FIN_ESTIMADA o _APROXIMADA y `fin_base`, la fecha de la que
    # parte la estimación con su nombre delante. Ver `fin_estimado`.
    fecha_fin_estimada: str | None = None
    fin_origen: str | None = None
    fin_base: str | None = None
    # Si es un sistema dinámico de adquisición, cuando la fuente lo dice: True (lo es),
    # False (no lo es: p. ej. un contrato basado en uno) o None (no lo dice; entonces
    # decide el título, ver `parece_sda`).
    sda: bool | None = None

    # Criterios de adjudicación (pesos porcentuales 0..100).
    peso_precio: float | None = None
    peso_tecnico: float | None = None
    peso_subjetivo: float | None = None

    # Competencia real en la adjudicación (PLACSP TenderResult).
    num_ofertas: int | None = None
    oferta_mas_baja: float | None = None
    oferta_mas_alta: float | None = None
    ofertas_pyme: int | None = None
    adjudicatario_pyme: bool | None = None

    # NIF/CIF del adjudicatario (o varios unidos con ' · ').
    nif_adjudicatario: str | None = None

    # Contacto directo del órgano contratante.
    organo_telefono: str | None = None
    organo_email: str | None = None
    organo_web: str | None = None
    organo_perfil_url: str | None = None

    # Prórrogas previstas en el contrato.
    prorroga_texto: str | None = None
    prorroga_meses: float | None = None

    # Jerarquía administrativa y nivel de poder adjudicador.
    nivel_admin: str | None = None
    organo_padre: str | None = None
    dir3: str | None = None

    # Documentos nombrados y tipados: [{"tipo": "PCAP"|"PPT"|..., "nombre": ..., "url": ...}].
    documentos: list[dict] = field(default_factory=list)

    raw: dict = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.expediente = _texto(self.expediente)
        self.organo = _texto(self.organo)
        self.nif_organo = _texto(self.nif_organo)
        self.objeto = _texto(self.objeto)
        self.descripcion = _texto(self.descripcion)
        self.procedimiento = _texto(self.procedimiento)
        self.tipo_contrato = _texto(self.tipo_contrato)
        self.lugar = _texto(self.lugar)
        self.lote_desc = _texto(self.lote_desc)
        self.adjudicatario = _texto(self.adjudicatario)
        self.cpv = normalizar_cpv(self.cpv)
        self.importe_sin_iva = _importe(self.importe_sin_iva)
        self.valor_estimado = _importe(self.valor_estimado)
        self.importe_adjudicacion = _importe(self.importe_adjudicacion)
        self.fecha_publicacion = _fecha_iso(self.fecha_publicacion)
        self.fecha_limite_presentacion = _fecha_iso(self.fecha_limite_presentacion)
        self.fecha_actualizacion = _fecha_iso(self.fecha_actualizacion)
        self.fecha_adjudicacion = _fecha_iso(self.fecha_adjudicacion)
        self.fecha_inicio_ejecucion = _fecha_iso(self.fecha_inicio_ejecucion)
        self.fecha_fin_prevista = _fecha_iso(self.fecha_fin_prevista)
        self.urls_pliegos = [u for u in dict.fromkeys(self.urls_pliegos or []) if u]
        self.nif_adjudicatario = _texto(self.nif_adjudicatario)
        self.organo_telefono = _texto(self.organo_telefono)
        self.organo_email = _texto(self.organo_email)
        self.organo_web = _texto(self.organo_web)
        self.organo_perfil_url = _texto(self.organo_perfil_url)
        self.nivel_admin = _texto(self.nivel_admin)
        self.organo_padre = _texto(self.organo_padre)
        self.dir3 = _texto(self.dir3)
        self.oferta_mas_baja = _importe(self.oferta_mas_baja)
        self.oferta_mas_alta = _importe(self.oferta_mas_alta)
        if self.prorroga_texto:
            limpio, meses_p = parsear_prorroga(self.prorroga_texto)
            self.prorroga_texto = limpio
            if self.prorroga_meses is None:
                self.prorroga_meses = meses_p
        if self.documentos:
            vistos_u = set()
            limpios = []
            for doc in self.documentos:
                if isinstance(doc, dict) and doc.get("url") and doc["url"] not in vistos_u:
                    vistos_u.add(doc["url"])
                    limpios.append({
                        "tipo": _texto(doc.get("tipo")) or "Documento",
                        "nombre": _texto(doc.get("nombre")) or _texto(doc.get("tipo")) or "Documento",
                        "url": doc["url"],
                    })
            self.documentos = limpios

        # Si la fuente no publica fecha de fin, se deduce del inicio (o, en su
        # defecto, de la adjudicación) más la duración.
        if not self.fecha_fin_prevista and self.duracion_meses:
            arranque = self.fecha_inicio_ejecucion or self.fecha_adjudicacion
            self.fecha_fin_prevista = _sumar_meses(arranque, self.duracion_meses)

        self.fecha_formalizacion = _fecha_iso(self.fecha_formalizacion)
        self.fecha_anuncio_adjudicacion = _fecha_iso(self.fecha_anuncio_adjudicacion)
        self.fecha_fin_estimada, self.fin_origen, self.fin_base = fin_estimado(
            self.fecha_fin_prevista, self.duracion_meses, self.fecha_formalizacion,
            self.fecha_anuncio_adjudicacion, self.fecha_publicacion, self.adjudicatario)

        if not self.clave_grupo:
            self.clave_grupo = self._clave_grupo()

    def _clave_grupo(self) -> str:
        """Agrupa los anuncios de un mismo expediente a lo largo de su vida.

        Una licitación genera varios anuncios (licitación, corrección, adjudicación
        por lotes) y cada uno es un registro distinto: LANTIK aparecía dos veces y
        CSIRT Canarias cuatro. En PLACSP el expediente se mantiene entre anuncios y
        sirve de clave; en TED el «expediente» es el número de publicación, único por
        anuncio, así que ahí hay que agrupar por título.
        """
        organo = re.sub(r"[^a-z0-9]+", "", (self.organo or "").lower())[:40]
        if self.fuente.startswith("ted"):
            ancla = re.sub(r"[^a-z0-9]+", "", titulo_util_ted(self.objeto).lower())[:80]
        else:
            ancla = re.sub(r"[^a-z0-9]+", "", (self.expediente or self.objeto or "").lower())[:40]
        if not ancla:
            return f"{self.fuente}:{self.id_externo}"
        return f"{organo}|{ancla}"

    @property
    def clave(self) -> str:
        return f"{self.fuente}:{self.id_externo}"

    @property
    def texto_busqueda(self) -> str:
        """Lo que se indexa en FTS5, para la caja de búsqueda libre de la bandeja.

        Lleva el expediente y el nombre del órgano a propósito: buscar «Ayuntamiento de
        Viladecans» o un número de expediente es exactamente lo que se espera de una
        caja de búsqueda. Lo que NO puede llevarlos es el texto sobre el que corren las
        reglas; para eso está `texto_reglas`.
        """
        partes = [self.objeto, self.descripcion, self.lote_desc, self.expediente, self.organo]
        return " \n".join(p for p in partes if p)

    @property
    def texto_reglas(self) -> str:
        """Sobre lo que corre el motor de reglas: el CONTRATO, no quién lo saca.

        Durante un tiempo esto y `texto_busqueda` eran el mismo campo, y el nombre del
        organismo contratante entraba en el matching. En España los organismos se
        llaman «Instituto Nacional de CIBERSEGURIDAD», «Departament d'Educació i
        FORMACIÓ Professional», «Fundación Estatal para la FORMACIÓN en el Empleo» o
        «ENS d'Abastament d'Aigua Ter-Llobregat», así que el nombre regalaba el término
        débil, el contexto requerido, o los dos.

        Medido antes de arreglarlo: de las 535 coincidencias del perfil de
        concienciación, 125 —el 23 %, una de cada cuatro fichas de la bandeja— entraban
        solo por el nombre del órgano. Entre ellas, «Formación en Gestión de Proyectos
        Europeos y soft-skills» del INCIBE, formación en riesgos laborales de una
        empresa de aguas y obras de un módulo prefabricado. Ninguna de las 125 llevaba
        un término fuerte, así que quitar el órgano no costó ni un verdadero positivo.

        El expediente también se queda fuera: es un código, y lo que casara dentro de
        «F260000477_492» sería casualidad, no señal.
        """
        return componer_texto_reglas(self.objeto, self.descripcion, self.lote_desc)

    @property
    def importe_referencia(self) -> float | None:
        """El importe con el que se aplican las reglas de los perfiles y se unen anuncios.

        NO es el que se enseña: ese es el presupuesto base cuando se publica (ver
        `consultas._comun.IMPORTE_SQL`). Aquí manda el valor estimado a propósito. Es el
        único que publican igual PLACSP y TED, y con él se reconoce que dos anuncios son
        el mismo expediente (`db.fusionar_grupos_ted`); y el mínimo de los perfiles sigue
        midiendo el contrato entero, con sus prórrogas: con el presupuesto base habrían
        salido de la Bandeja 20 fichas de 629.
        """
        for valor in (self.valor_estimado, self.importe_sin_iva, self.importe_adjudicacion):
            if valor:
                return valor
        return None

    def huella(self) -> str:
        """Hash del contenido relevante: si cambia, es una versión nueva.

        Deliberadamente NO incluye `fecha_actualizacion` ni `raw`. PLACSP republica
        una licitación cada vez que se toca cualquier cosa, y sin esto el equipo
        recibiría la misma alerta ocho veces por la misma licitación.
        """
        relevante = {
            k: v
            for k, v in asdict(self).items()
            if k not in {"raw", "fecha_actualizacion"} | CAMPOS_FUERA_DE_HUELLA
        }
        serializado = json.dumps(relevante, sort_keys=True, ensure_ascii=False, default=str)
        return hashlib.sha256(serializado.encode("utf-8")).hexdigest()

    @property
    def documentos_json(self) -> str | None:
        return json.dumps(self.documentos, ensure_ascii=False) if self.documentos else None

    @property
    def adjudicatario_pyme_int(self) -> int | None:
        return None if self.adjudicatario_pyme is None else int(bool(self.adjudicatario_pyme))

    def a_fila(self) -> dict:
        d = asdict(self)
        d["cpv"] = " ".join(self.cpv)
        d["urls_pliegos"] = json.dumps(self.urls_pliegos, ensure_ascii=False)
        d["documentos"] = self.documentos_json
        d["adjudicatario_pyme"] = self.adjudicatario_pyme_int
        d["raw"] = json.dumps(self.raw, ensure_ascii=False, default=str)
        d["huella"] = self.huella()
        d["texto_busqueda"] = self.texto_busqueda
        # Los dos ya normalizados: `texto_norm` lo usa la búsqueda libre y
        # `texto_reglas_norm` el motor de reglas. Normalizar en la ingesta y no en cada
        # evaluación es lo que permite pasarle `ya_normalizado=True` a `evaluar()`.
        d["texto_norm"] = normalizar(self.texto_busqueda)
        d["texto_reglas_norm"] = normalizar(self.texto_reglas)
        d["importe_referencia"] = self.importe_referencia
        d["sda"] = self.es_sda
        return d

    @property
    def es_sda(self) -> int | None:
        """1 si es un SDA, 0 si la fuente dice que no, None si no se sabe (ver `parece_sda`).

        None y no 0 cuando ni la fuente ni el título lo dicen: así `db.propagar_sda` puede
        extenderle la marca de otro anuncio del mismo expediente sin pisar un «no» de la
        fuente.
        """
        if self.sda is not None:
            return int(self.sda)
        return 1 if parece_sda(self.objeto, self.procedimiento, self.fecha_publicacion,
                               self.fecha_limite_presentacion) else None
