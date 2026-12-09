"""Conector de la Plataforma de Contratación del Sector Público (PLACSP).

PLACSP no tiene API REST. Publica ficheros ATOM con carga CODICE 2.07:

- Feed diario: `<dataset>.atom`, que encadena snapshots hacia atrás mediante
  `<link rel="next">`. El nombre del siguiente lleva el timestamp
  (`..._20260805_201501.atom`), así que la ingesta incremental consiste en seguir
  la cadena hasta cruzar el cursor de la última ejecución.
- ZIP anuales para el histórico, con ficheros .atom de hasta 500 entradas dentro.
- ZIP mensuales (`<dataset>_AAAAMM.zip`; el del mes en curso, hasta el día anterior).
  Con ellos se cierra el hueco cuando la ingesta diaria llega al tope de páginas sin
  alcanzar el cursor (ver `FuentePLACSP._cerrar_hueco`).

Cuatro datasets, todos con el mismo formato. Las consultas preliminares de mercado
son las más interesantes comercialmente: es la administración preguntando al
mercado ANTES de redactar el pliego.
"""

from __future__ import annotations

import io
import logging
import re
import time
import zipfile
from datetime import date, datetime
from pathlib import Path
from typing import Iterator
from xml.etree import ElementTree as ET

from .. import net, progreso, rutas
from ..model import (
    ESTADO_ADJUDICADA, ESTADO_ANULADA, ESTADO_DESCONOCIDO, ESTADO_EVALUACION,
    ESTADO_PREVIO, ESTADO_PUBLICADA, ESTADO_RESUELTA, Licitacion, _importe,
    duracion_a_meses,
)
from .base import ccaa_desde_nuts

log = logging.getLogger(__name__)

BASE = "https://contrataciondelestado.es/sindicacion"

# (clave, carpeta de sindicación, nombre base del fichero)
DATASETS = {
    "licitaciones": ("sindicacion_643", "licitacionesPerfilesContratanteCompleto3"),
    "menores": ("sindicacion_1143", "contratosMenoresPerfilesContratantes"),
    "agregadas": ("sindicacion_1044", "PlataformasAgregadasSinMenores"),
    "consultas_previas": ("sindicacion_1403", "CPM_SectorPublico"),
}

# Cuánto se da por bueno el ZIP del año EN CURSO antes de volver a pedirlo. PLACSP lo
# reescribe cada día, así que el `licitaciones_2026.zip` bajado en agosto no trae
# septiembre ni octubre: reutilizarlo en noviembre hace parecer que 2026 está completo
# cuando le faltan semanas, y como la ingesta incremental solo mira hacia delante, ese
# hueco no lo rellena nadie.
#
# 24 h y no una semana porque `historico()` solo se invoca desde `--backfill` y
# `--primera-carga`, nunca desde la ingesta diaria: quien llega aquí está pidiendo
# histórico, o sea datos frescos. Y relanzar el mismo día una carga inicial que se
# cortó —el caso repetido de verdad— sigue reaprovechando la caché.
HORAS_CADUCIDAD_ANIO_EN_CURSO = 24

NS = {
    "a": "http://www.w3.org/2005/Atom",
    "at": "http://purl.org/atompub/tombstones/1.0",
    "cbc": "urn:dgpe:names:draft:codice:schema:xsd:CommonBasicComponents-2",
    "cac": "urn:dgpe:names:draft:codice:schema:xsd:CommonAggregateComponents-2",
    "cac-pe": "urn:dgpe:names:draft:codice-place-ext:schema:xsd:CommonAggregateComponents-2",
    "cbc-pe": "urn:dgpe:names:draft:codice-place-ext:schema:xsd:CommonBasicComponents-2",
}

# Lista oficial SyndicationContractFolderStatusCode-2.04
ESTADOS_CODICE = {
    "PRE": ESTADO_PREVIO,
    "PUB": ESTADO_PUBLICADA,
    "EV": ESTADO_EVALUACION,
    "ADJ": ESTADO_ADJUDICADA,
    "RES": ESTADO_RESUELTA,
    "ANUL": ESTADO_ANULADA,
}

# ContractCode-2.08 (cbc:TypeCode de ProcurementProject)
TIPOS_CONTRATO = {
    "1": "Suministros",
    "2": "Servicios",
    "3": "Obras",
    "7": "Administrativo especial",
    "8": "Privado",
    "21": "Gestión de servicios públicos",
    "22": "Concesión de servicios",
    "31": "Concesión de obras públicas",
    "32": "Concesión de obras",
    "40": "Colaboración público-privada",
    "50": "Patrimonial",
}

# TenderingProcessCode-2.08. Ojo: el código 9 (Abierto simplificado) es el más
# frecuente con diferencia, y es fácil confundirlo con el 10.
PROCEDIMIENTOS = {
    "1": "Abierto",
    "2": "Restringido",
    "3": "Negociado sin publicidad",
    "4": "Negociado con publicidad",
    "5": "Diálogo competitivo",
    "6": "Contrato menor",
    "7": "Basado en acuerdo marco",
    "8": "Concurso de proyectos",
    "9": "Abierto simplificado",
    "10": "Asociación para la innovación",
    "11": "Derivado de asociación para la innovación",
    "12": "Basado en sistema dinámico de adquisición",
    "13": "Licitación con negociación",
    "100": "Normas internas",
    "999": "Otros",
}

# `cbc:ContractingSystemCode` (lista ContractingSystemTypeCode-2.08 de CODICE): qué
# sistema de contratación es. Comprobado contra los títulos de una muestra: 2 establece un
# sistema dinámico de adquisición y 4 es un contrato basado en uno (con su plazo de
# verdad). El resto (0 no aplica, 1 y 3 acuerdo marco) no dice nada de SDA: None deja
# decidir al título (ver `model.parece_sda`).
SISTEMAS_SDA = {"2": True, "4": False}

_RE_NIF = re.compile(r"^[A-Z]\d{8}$|^\d{8}[A-Z]$|^[A-Z]\d{7}[A-Z0-9]$")


def _txt(elem, ruta: str) -> str | None:
    if elem is None:
        return None
    hijo = elem.find(ruta, NS)
    if hijo is None or hijo.text is None:
        return None
    valor = hijo.text.strip()
    return valor or None


def _todos(elem, ruta: str) -> list[str]:
    if elem is None:
        return []
    return [e.text.strip() for e in elem.findall(ruta, NS) if e is not None and e.text]


def _fecha_hora(elem, ruta_base: str) -> str | None:
    """Combina EndDate + EndTime, que CODICE publica en elementos separados."""
    fecha = _txt(elem, f"{ruta_base}/cbc:EndDate")
    if not fecha:
        return None
    fecha = fecha.split("+")[0].split("Z")[0]
    hora = _txt(elem, f"{ruta_base}/cbc:EndTime")
    if hora:
        hora = hora.split("+")[0].split("Z")[0]
        return f"{fecha}T{hora}"
    return fecha


def _periodo_ejecucion(proyecto) -> tuple[float | None, str | None, str | None]:
    """Duración y fechas de ejecución. Devuelve (meses, inicio, fin).

    `cbc:DurationMeasure` lleva la unidad en el atributo `unitCode`, y en los datos
    reales aparecen MON, DAY y ANN mezclados: leer el número sin la unidad convierte
    un contrato de 11 años en uno de 11 meses.
    """
    if proyecto is None:
        return None, None, None
    periodo = proyecto.find("cac:PlannedPeriod", NS)
    if periodo is None:
        return None, None, None

    medida = periodo.find("cbc:DurationMeasure", NS)
    meses = None
    if medida is not None:
        meses = duracion_a_meses(medida.text, medida.get("unitCode"))

    inicio = _txt(periodo, "cbc:StartDate")
    fin = _txt(periodo, "cbc:EndDate")
    return meses, inicio, fin


def _nif(party) -> str | None:
    for ident in _todos(party, "cac:PartyIdentification/cbc:ID"):
        if _RE_NIF.match(ident.upper()):
            return ident.upper()
    return None


def _urls_pliegos(cfs) -> list[str]:
    """Solo los pliegos de verdad, no los 20 anexos y actas de la mesa.

    LegalDocumentReference = pliego de cláusulas administrativas,
    TechnicalDocumentReference = pliego de prescripciones técnicas.
    """
    urls: list[str] = []
    for ruta in (
        "cac:LegalDocumentReference",
        "cac:TechnicalDocumentReference",
        "cac:AdditionalDocumentReference",
    ):
        for ref in cfs.findall(ruta, NS):
            uri = _txt(ref, "cac:Attachment/cac:ExternalReference/cbc:URI")
            if uri and uri not in urls:
                urls.append(uri)
    return urls


def _fecha_publicacion(cfs) -> str | None:
    """Primera fecha en que se publicó en el perfil del contratante."""
    fechas = []
    for info in cfs.findall("cac-pe:ValidNoticeInfo", NS):
        for est in info.findall("cac-pe:AdditionalPublicationStatus", NS):
            medio = _txt(est, "cbc-pe:PublicationMediaName") or ""
            if "perfil" not in medio.lower():
                continue
            for ref in est.findall("cac-pe:AdditionalPublicationDocumentReference", NS):
                f = _txt(ref, "cbc:IssueDate")
                if f:
                    fechas.append(f.split("+")[0])
    return min(fechas) if fechas else None


def _fecha_anuncio_adjudicacion(cfs) -> str | None:
    """Cuándo se publicó el anuncio de adjudicación (`DOC_CAN_ADJ`), en cualquier medio.

    El feed de plataformas agregadas no publica nunca `AwardDate`, pero sí este anuncio,
    que sale pocos días después de adjudicar: con la duración, da una fecha de fin
    estimada en lugar de ninguna.
    """
    fechas = []
    for info in cfs.findall("cac-pe:ValidNoticeInfo", NS):
        if (_txt(info, "cbc-pe:NoticeTypeCode") or "") != "DOC_CAN_ADJ":
            continue
        for ref in info.findall(
                "cac-pe:AdditionalPublicationStatus/cac-pe:AdditionalPublicationDocumentReference",
                NS):
            f = _txt(ref, "cbc:IssueDate")
            if f:
                fechas.append(f.split("+")[0])
    return min(fechas) if fechas else None


def _texto_lotes(cfs) -> tuple[str | None, str | None, list[dict]]:
    """Devuelve (lote_num, lote_desc, detalle).

    Decisión de diseño: se emite UNA fila por licitación, no una por lote, y el
    texto de todos los lotes se concatena en `lote_desc` para que el índice de
    texto lo vea. Emitir una fila por lote duplicaría la misma licitación en la
    bandeja, y lo que se necesita es justo lo contrario: que una licitación
    genérica de ciberseguridad aparezca porque UNO de sus lotes habla de
    concienciación.
    """
    lotes = cfs.findall("cac:ProcurementProject/cac:ProcurementProjectLot", NS)
    if not lotes:
        lotes = cfs.findall("cac:ProcurementProjectLot", NS)
    if not lotes:
        return None, None, []

    detalle, textos = [], []
    for lote in lotes:
        num = _txt(lote, "cbc:ID")
        nombre = _txt(lote, "cac:ProcurementProject/cbc:Name")
        desc = _txt(lote, "cac:ProcurementProject/cbc:Description")
        cpvs = _todos(
            lote,
            "cac:ProcurementProject/cac:RequiredCommodityClassification/cbc:ItemClassificationCode",
        )
        importe = _txt(lote, "cac:ProcurementProject/cac:BudgetAmount/cbc:TaxExclusiveAmount")
        detalle.append(
            {"lote": num, "nombre": nombre, "descripcion": desc, "cpv": cpvs, "importe": importe}
        )
        trozo = " · ".join(p for p in (f"Lote {num}" if num else None, nombre, desc) if p)
        if trozo:
            textos.append(trozo)

    if len(lotes) == 1:
        único = detalle[0]
        return único["lote"], " · ".join(
            p for p in (único["nombre"], único["descripcion"]) if p
        ) or None, detalle

    return None, "\n".join(textos) or None, detalle


def _urls_generales(cfs) -> list[str]:
    """Documentos de las consultas preliminares, que no traen pliegos como tales."""
    urls = []
    for doc in cfs.findall("cac-pe:GeneralDocument", NS):
        uri = _txt(
            doc,
            "cac-pe:GeneralDocumentDocumentReference/cac:Attachment/cac:ExternalReference/cbc:URI",
        )
        if uri and uri not in urls:
            urls.append(uri)
    return urls


def parsear_consulta_previa(entry, pmc) -> Licitacion | None:
    """Consultas preliminares de mercado.

    Formato distinto al de las licitaciones: el elemento de carga es
    `PreliminaryMarketConsultationStatus`, el identificador es
    `PreliminaryMarketConsultationID` y el plazo es `LimitDate` (sin hora). No
    llevan presupuesto, de ahí que el filtro por importe deba ignorar los importes
    desconocidos en lugar de descartarlos.

    Merecen conector propio porque son la fase en la que todavía se puede influir
    en el pliego: cuando sale el anuncio de licitación ya solo queda competir.
    """
    id_entry = _txt(entry, "a:id")
    if not id_entry:
        return None
    id_externo = id_entry.rstrip("/").rsplit("/", 1)[-1]

    proyecto = pmc.find("cac:ProcurementProject", NS)
    parte = pmc.find("cac-pe:LocatedContractingParty/cac:Party", NS)
    enlace = entry.find("a:link", NS)
    estado_origen = _txt(pmc, "cbc-pe:PreliminaryMarketConsultationStatusCode")
    nuts = _txt(proyecto, "cac:RealizedLocation/cbc:CountrySubentityCode") if proyecto is not None else None

    objeto = (
        _txt(pmc, "cbc:ConsultationName")
        or (_txt(proyecto, "cbc:Name") if proyecto is not None else None)
        or _txt(entry, "a:title")
    )

    return Licitacion(
        fuente="placsp:consultas_previas",
        id_externo=f"consultas_previas:{id_externo}",
        expediente=_txt(pmc, "cbc:PreliminaryMarketConsultationID"),
        organo=_txt(parte, "cac:PartyName/cbc:Name"),
        nif_organo=_nif(parte),
        objeto=objeto,
        descripcion=_txt(proyecto, "cbc:Name") if proyecto is not None else None,
        cpv=_todos(
            proyecto, "cac:RequiredCommodityClassification/cbc:ItemClassificationCode"
        ) if proyecto is not None else [],
        procedimiento="Consulta preliminar de mercado",
        tipo_contrato=TIPOS_CONTRATO.get(
            _txt(proyecto, "cbc:TypeCode") if proyecto is not None else None
        ),
        estado=ESTADO_PREVIO,
        estado_origen=estado_origen,
        fecha_publicacion=_txt(pmc, "cbc:PlannedDate") or _fecha_publicacion(pmc),
        fecha_limite_presentacion=_txt(pmc, "cbc:LimitDate"),
        fecha_actualizacion=_txt(entry, "a:updated"),
        nuts=nuts,
        lugar=_txt(proyecto, "cac:RealizedLocation/cbc:CountrySubentity") if proyecto is not None else None,
        ccaa=ccaa_desde_nuts(nuts),
        url_detalle=enlace.get("href") if enlace is not None else None,
        urls_pliegos=_urls_generales(pmc),
        raw={"condiciones": _txt(pmc, "cbc:ConditionsText"), "id_entry": id_entry},
    )


def _adjudicaciones(cfs) -> list[dict]:
    """Todos los `cac:TenderResult` de la entrada, uno por lote (o por ganadora).

    Antes solo se leía el primero. Medido en el ZIP de 2026: el 15 % de las entradas con
    resultado tenían más de uno, en 147 de cada mil con ganadoras distintas, y en 17 el
    primero no tenía ganadora (desierto) y el siguiente sí, así que se guardaba sin
    adjudicatario un expediente adjudicado.
    """
    salida = []
    for r in cfs.findall("cac:TenderResult", NS):
        salida.append({
            "lote": _txt(r, "cac:AwardedTenderedProject/cbc:ProcurementProjectLotID"),
            "adjudicatario": _txt(r, "cac:WinningParty/cac:PartyName/cbc:Name"),
            "importe": (
                _txt(r, "cac:AwardedTenderedProject/cac:LegalMonetaryTotal/cbc:TaxExclusiveAmount")
                or _txt(r, "cac:AwardedTenderedProject/cac:LegalMonetaryTotal/cbc:PayableAmount")),
            "fecha": _txt(r, "cbc:AwardDate"),
            "formalizacion": (_txt(r, "cac:Contract/cbc:IssueDate") or "").split("+")[0] or None,
            "resultado": _txt(r, "cbc:ResultCode"),
        })
    return salida


def resumir_adjudicaciones(resultados: list[dict]) -> dict:
    """De todos los resultados, lo que cabe en una ficha.

    - adjudicatario: las ganadoras distintas, en orden, unidas con « · » como hace TED
      (`consultas.empresas_en` las vuelve a separar para los rankings);
    - importe: por lote el mayor publicado, y la suma de los lotes. Un acuerdo marco con
      veinte empresas en el mismo lote repite el importe del lote en cada resultado, y
      sumarlos lo multiplicaba por veinte;
    - fechas: la primera adjudicación y la primera formalización.
    """
    if not resultados:
        return {"adjudicatario": None, "importe_adjudicacion": None,
                "fecha_adjudicacion": None, "fecha_formalizacion": None}
    if len(resultados) == 1:
        r = resultados[0]
        return {"adjudicatario": r["adjudicatario"], "importe_adjudicacion": r["importe"],
                "fecha_adjudicacion": r["fecha"], "fecha_formalizacion": r["formalizacion"]}
    ganadoras: list[str] = []
    por_lote: dict = {}
    for r in resultados:
        nombre = (r["adjudicatario"] or "").strip()
        if nombre and nombre not in ganadoras:
            ganadoras.append(nombre)
        importe = _importe(r["importe"])
        if nombre and importe is not None:
            por_lote[r["lote"]] = max(por_lote.get(r["lote"], 0.0), importe)
    fechas = sorted(r["fecha"] for r in resultados if r["fecha"])
    formalizaciones = sorted(r["formalizacion"] for r in resultados if r["formalizacion"])
    return {
        "adjudicatario": " · ".join(ganadoras) or None,
        "importe_adjudicacion": sum(por_lote.values()) if por_lote else None,
        "fecha_adjudicacion": fechas[0] if fechas else None,
        "fecha_formalizacion": formalizaciones[0] if formalizaciones else None,
    }


def parsear_entry(entry, dataset: str) -> Licitacion | None:
    """Traduce un <entry> del ATOM a nuestro modelo. None si no es aprovechable."""
    cfs = entry.find("cac-pe:ContractFolderStatus", NS)
    if cfs is None:
        pmc = entry.find("cac-pe:PreliminaryMarketConsultationStatus", NS)
        if pmc is not None:
            return parsear_consulta_previa(entry, pmc)
        return None

    id_entry = _txt(entry, "a:id")
    if not id_entry:
        return None
    # https://.../sindicacion/licitacionesPerfilContratante/19498 -> 19498
    id_externo = id_entry.rstrip("/").rsplit("/", 1)[-1]

    proyecto = cfs.find("cac:ProcurementProject", NS)
    parte = cfs.find("cac-pe:LocatedContractingParty/cac:Party", NS)

    estado_origen = _txt(cfs, "cbc-pe:ContractFolderStatusCode")
    nuts = _txt(proyecto, "cac:RealizedLocation/cbc:CountrySubentityCode") if proyecto is not None else None

    enlace = entry.find("a:link", NS)
    url_detalle = enlace.get("href") if enlace is not None else None

    resultados = _adjudicaciones(cfs)
    adjudicacion = resumir_adjudicaciones(resultados)
    lote_num, lote_desc, lotes = _texto_lotes(cfs)

    proc = _txt(cfs, "cac:TenderingProcess/cbc:ProcedureCode")
    sistema = _txt(cfs, "cac:TenderingProcess/cbc:ContractingSystemCode")
    tipo = _txt(proyecto, "cbc:TypeCode") if proyecto is not None else None
    meses, inicio, fin = _periodo_ejecucion(proyecto)

    return Licitacion(
        fuente=f"placsp:{dataset}",
        id_externo=f"{dataset}:{id_externo}",
        expediente=_txt(cfs, "cbc:ContractFolderID"),
        organo=_txt(parte, "cac:PartyName/cbc:Name"),
        nif_organo=_nif(parte),
        objeto=_txt(proyecto, "cbc:Name") if proyecto is not None else _txt(entry, "a:title"),
        descripcion=_txt(proyecto, "cbc:Description") if proyecto is not None else None,
        cpv=_todos(
            proyecto, "cac:RequiredCommodityClassification/cbc:ItemClassificationCode"
        ) if proyecto is not None else [],
        importe_sin_iva=_txt(proyecto, "cac:BudgetAmount/cbc:TaxExclusiveAmount") if proyecto is not None else None,
        valor_estimado=_txt(
            proyecto, "cac:BudgetAmount/cbc:EstimatedOverallContractAmount"
        ) if proyecto is not None else None,
        procedimiento=PROCEDIMIENTOS.get(proc, proc),
        tipo_contrato=TIPOS_CONTRATO.get(tipo, tipo),
        estado=ESTADOS_CODICE.get(estado_origen or "", ESTADO_DESCONOCIDO),
        estado_origen=estado_origen,
        fecha_publicacion=_fecha_publicacion(cfs),
        fecha_limite_presentacion=_fecha_hora(
            cfs, "cac:TenderingProcess/cac:TenderSubmissionDeadlinePeriod"
        ),
        fecha_actualizacion=_txt(entry, "a:updated"),
        nuts=nuts,
        lugar=_txt(proyecto, "cac:RealizedLocation/cbc:CountrySubentity") if proyecto is not None else None,
        ccaa=ccaa_desde_nuts(nuts),
        url_detalle=url_detalle,
        urls_pliegos=_urls_pliegos(cfs),
        lote_num=lote_num,
        lote_desc=lote_desc,
        adjudicatario=adjudicacion["adjudicatario"],
        importe_adjudicacion=adjudicacion["importe_adjudicacion"],
        fecha_adjudicacion=adjudicacion["fecha_adjudicacion"],
        duracion_meses=meses,
        fecha_inicio_ejecucion=inicio,
        fecha_fin_prevista=fin,
        # Solo sirven para estimar el fin cuando no hay adjudicación con que calcularlo.
        fecha_formalizacion=adjudicacion["fecha_formalizacion"],
        fecha_anuncio_adjudicacion=_fecha_anuncio_adjudicacion(cfs),
        sda=SISTEMAS_SDA.get(sistema),
        raw={"id_entry": id_entry,
             **({"lotes": lotes} if lotes else {}),
             # El detalle por lote, cuando hay más de un resultado.
             **({"adjudicaciones": resultados} if len(resultados) > 1 else {})},
    )


def parsear_atom(datos: bytes, dataset: str) -> tuple[list[Licitacion], str | None, str | None]:
    """Parsea un fichero ATOM completo.

    Devuelve (licitaciones, url_siguiente, updated_del_feed). Se usa iterparse para
    no cargar en memoria los .atom de 500 entradas del histórico enteros.
    """
    licitaciones: list[Licitacion] = []
    url_siguiente = None
    feed_updated = None

    fuente = io.BytesIO(datos)
    contexto = ET.iterparse(fuente, events=("end",))
    for _, elem in contexto:
        etiqueta = elem.tag.split("}")[-1]

        if etiqueta == "link" and elem.get("rel") == "next":
            url_siguiente = elem.get("href")

        elif etiqueta == "updated" and feed_updated is None and elem.text:
            # El primer <updated> del documento es el del feed, no el de una entry.
            feed_updated = elem.text.strip()

        elif etiqueta == "entry":
            try:
                lic = parsear_entry(elem, dataset)
            except Exception as exc:  # noqa: BLE001
                log.warning("Entrada de %s ilegible, se salta: %s", dataset, exc)
                lic = None
            if lic is not None:
                licitaciones.append(lic)
            elem.clear()

        elif etiqueta == "deleted-entry":
            # Lápida de atompub: la licitación se retiró. No la borramos (el
            # historial es útil), simplemente no la actualizamos.
            elem.clear()

    return licitaciones, url_siguiente, feed_updated


def _instante(texto: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(texto.strip().replace("Z", "+00:00")) if texto else None
    except ValueError:
        return None


def ya_visto(feed_updated: str | None, cursor: str | None) -> bool:
    """¿Esta página es del cursor o anterior? Comparando instantes, no texto.

    Como texto, «…+02:00» y «…+01:00» se ordenan mal en el cambio de hora: una página de
    las 02:30+02:00 parecía posterior a una de las 02:00+01:00, que es media hora después.
    """
    if not cursor or not feed_updated:
        return False
    a, b = _instante(feed_updated), _instante(cursor)
    if a is None or b is None or (a.tzinfo is None) != (b.tzinfo is None):
        return feed_updated <= cursor
    return a <= b


def meses_entre(desde: str, hasta: date) -> list[str]:
    """Los meses AAAAMM del instante `desde` al mes de `hasta`, ambos incluidos."""
    inicio = _instante(desde)
    anio, mes = (inicio.year, inicio.month) if inicio else (hasta.year, hasta.month)
    salida = []
    while (anio, mes) <= (hasta.year, hasta.month):
        salida.append(f"{anio}{mes:02d}")
        anio, mes = (anio + 1, 1) if mes == 12 else (anio, mes + 1)
    return salida


def _es_anio_en_curso(anio: int, hoy: date | None = None) -> bool:
    """Los años cerrados son inmutables; el actual crece todos los días.

    `hoy` se pasa para poder fijarlo en las pruebas, igual que en
    `pipeline.anios_primera_carga`.
    """
    return anio == (hoy or date.today()).year


def _horas_desde_la_descarga(destino: Path) -> float | None:
    """Horas desde que se acabó de escribir el fichero. None si no se puede saber.

    Vale el mtime porque `net.descargar_a_fichero` termina moviendo el `.parcial`
    encima del destino: la fecha del fichero es el instante en que se terminó de bajar,
    que es exactamente la pregunta que hay que responder («¿de cuándo son estos
    datos?») y no cuándo lo generó PLACSP.
    """
    try:
        return (time.time() - destino.stat().st_mtime) / 3600
    except OSError:
        return None


class FuentePLACSP:
    """Conector de un dataset concreto de PLACSP."""

    def __init__(self, dataset: str = "licitaciones", *, max_paginas: int = 60,
                 paginas_primera_vez: int = 1, dir_cache: Path | None = None):
        if dataset not in DATASETS:
            raise ValueError(f"Dataset desconocido: {dataset}. Opciones: {list(DATASETS)}")
        self.dataset = dataset
        self.nombre = f"placsp:{dataset}"
        self.max_paginas = max_paginas
        self.paginas_primera_vez = max(1, paginas_primera_vez)
        # Donde dice `rutas`, no junto al código: en la app empaquetada el código está
        # dentro del .app, y los ZIP anuales (más de 1 GB) acababan dentro del bundle,
        # mientras `estado` y el diagnóstico los buscaban en Application Support.
        self.dir_cache = dir_cache or rutas.CACHE
        self._cursor_nuevo: str | None = None
        self._frescura: str | None = None

    @property
    def _url_feed(self) -> str:
        carpeta, base = DATASETS[self.dataset]
        return f"{BASE}/{carpeta}/{base}.atom"

    def _url_zip(self, anio: int | str) -> str:
        carpeta, base = DATASETS[self.dataset]
        return f"{BASE}/{carpeta}/{base}_{anio}.zip"

    def incremental(self, cursor: str | None, hoy: date | None = None) -> Iterator[Licitacion]:
        """Sigue la cadena `rel=next` hasta cruzar el cursor de la última ingesta.

        Si se llega al tope de páginas sin cruzarlo, lo que falta se trae de los ZIP
        mensuales antes de dar el cursor por bueno: antes se escribía igual el cursor
        nuevo y ese tramo se perdía para siempre. Bastaban unos días con la aplicación
        cerrada, o que PLACSP volviera de un parón con todo de golpe.
        """
        url = self._url_feed
        paginas = 0
        vistas = set()
        alcanzado = False

        while url and paginas < self.max_paginas:
            if url in vistas:  # la cadena de PLACSP se ha visto ciclar alguna vez
                log.warning("La cadena de %s vuelve sobre sí misma en %s; se corta", self.nombre, url)
                break
            vistas.add(url)

            progreso.pagina()
            datos, _, codigo = net.descargar(url)
            if codigo == 304:
                break

            progreso.fase("interpretando el atom")
            licitaciones, siguiente, feed_updated = parsear_atom(datos, self.dataset)
            paginas += 1

            if self._cursor_nuevo is None and feed_updated:
                self._cursor_nuevo = feed_updated
            if self._frescura is None and feed_updated:
                self._frescura = feed_updated

            yield from licitaciones

            # Paramos cuando el snapshot es anterior al cursor: ya lo teníamos.
            if ya_visto(feed_updated, cursor):
                alcanzado = True
                log.info("%s: alcanzado el cursor %s tras %d página(s)", self.nombre, cursor, paginas)
                break
            if not cursor and paginas >= self.paginas_primera_vez:
                # Primera ejecución: unas pocas páginas y paramos. El histórico se
                # trae con --backfill, que usa los ZIP y es mucho más eficiente que
                # recorrer miles de snapshots diarios.
                #
                # Con el defecto (1) esto es una sola página, que es lo que necesita
                # la ingesta de cada mañana. La carga inicial pide más para cerrar el
                # hueco entre la fecha de corte del ZIP anual y hoy: sin eso, ese
                # tramo no lo trae nadie, porque en cuanto se escribe el cursor la
                # ingesta incremental solo mira hacia delante.
                break

            url = siguiente

        if cursor and not alcanzado and paginas >= self.max_paginas:
            log.warning(
                "%s: %d páginas sin llegar al cursor %s; lo que falta se trae de los ZIP "
                "mensuales.", self.nombre, self.max_paginas, cursor,
            )
            yield from self._cerrar_hueco(cursor, hoy or date.today())

    def _cerrar_hueco(self, cursor: str, hoy: date) -> Iterator[Licitacion]:
        """Trae los ZIP mensuales desde el mes del cursor hasta el actual.

        El del mes en curso llega hasta el día anterior y las páginas ya leídas cubren
        hoy, así que entre los dos no queda hueco. Los meses cerrados se reaprovechan de
        la caché; el en curso se pide siempre. Si un ZIP no se puede traer, la excepción
        sube y el cursor no avanza: la próxima búsqueda lo vuelve a intentar. Solo un 404
        —ese mes no está publicado— se salta con un aviso en el registro.
        """
        meses = meses_entre(cursor, hoy)
        for i, mes in enumerate(meses, 1):
            progreso.tarea(f"lo que faltaba de {mes[4:]}/{mes[:4]} (mes {i} de {len(meses)})")
            destino = self.dir_cache / f"{self.dataset}_{mes}.zip"
            en_curso = mes == f"{hoy.year}{hoy.month:02d}"
            if en_curso or not self._zip_utilizable(destino):
                destino.unlink(missing_ok=True)
                try:
                    net.descargar_a_fichero(self._url_zip(mes), destino)
                except net.ErrorRed as exc:
                    if exc.codigo == 404:
                        log.warning("%s: no hay ZIP mensual de %s; ese tramo queda sin traer",
                                    self.nombre, mes)
                        continue
                    raise
            yield from self._leer_zip(destino, mes)

    def _leer_zip(self, destino: Path, etiqueta) -> Iterator[Licitacion]:
        with zipfile.ZipFile(destino) as zf:
            nombres = sorted(n for n in zf.namelist() if n.endswith(".atom"))
            log.info("%s %s: %d ficheros atom", self.nombre, etiqueta, len(nombres))
            progreso.fase("leyendo el zip")
            # El número de ficheros del ZIP se conoce de antemano, así que aquí sí se
            # puede decir cuánto queda en lugar de solo cuánto va. Es lo que alimenta
            # la barra de progreso de la aplicación durante la carga inicial.
            for i, nombre in enumerate(nombres, 1):
                progreso.subtarea(i, len(nombres))
                with zf.open(nombre) as fh:
                    licitaciones, _, _ = parsear_atom(fh.read(), self.dataset)
                yield from licitaciones

    def _zip_utilizable(self, destino: Path) -> bool:
        """¿Se puede leer de verdad el ZIP que hay en la caché?

        `exists()` no basta, y esto no es teórico: un fichero puede tener su tamaño en el
        directorio y no tener ni un byte legible detrás. iCloud vacía los ficheros
        grandes de las carpetas sincronizadas y deja solo el hueco —`ls -lO` los marca
        «dataless»—, y una descarga cortada a lo bruto deja restos. En los dos casos
        `zipfile` responde BadZipFile en mitad de la ingesta, cuando ya se han invertido
        veinte minutos, y con el mensaje menos informativo posible.

        `is_zipfile` es barato incluso con 1,8 GB: busca el directorio central al final
        del fichero, no lo lee entero.
        """
        if not destino.exists():
            return False
        try:
            legible = zipfile.is_zipfile(destino)
        except OSError as exc:
            log.warning(
                "%s está en la caché pero no se puede leer (%s). Suele ser iCloud, que "
                "vacía los ficheros grandes de las carpetas sincronizadas y deja el "
                "hueco. Se descarga otra vez.", destino.name, exc,
            )
            return False
        if not legible:
            log.warning("%s está en la caché pero no es un ZIP (¿descarga cortada?). "
                        "Se descarga otra vez.", destino.name)
        return legible

    def _zip_caducado(self, destino: Path, anio: int) -> bool:
        """¿Hay que volver a pedir este ZIP aunque se pueda leer perfectamente?

        Solo el del año en curso. Los de años cerrados pesan 1,7 y 2,0 GB y volver a
        pedirlos no traería ni una licitación nueva.
        """
        if not _es_anio_en_curso(anio):
            return False
        horas = _horas_desde_la_descarga(destino)
        # Un mtime en el futuro —reloj mal puesto, copia restaurada— da negativo y se
        # da por reciente: es el lado seguro de equivocarse.
        if horas is None or horas < HORAS_CADUCIDAD_ANIO_EN_CURSO:
            return False
        log.info(
            "%s se descargó hace %.0f h y %s sigue en curso: se vuelve a pedir para no "
            "dar por completo un año al que le faltan semanas.",
            destino.name, horas, anio,
        )
        return True

    def historico(self, anio: int) -> Iterator[Licitacion]:
        """Descarga el ZIP anual y recorre los .atom que contiene."""
        destino = self.dir_cache / f"{self.dataset}_{anio}.zip"
        utilizable = self._zip_utilizable(destino)
        if not utilizable or self._zip_caducado(destino, anio):
            log.info("Descargando histórico %s %s...", self.nombre, anio)
            # Los contadores de ficheros son del ZIP del año anterior y aquí ya no
            # significan nada. Sin reiniciarlos, la aplicación seguía enseñando
            # «fichero 1398 de 1398» con la barra clavada al 100% durante los cuarenta
            # minutos de descarga, que es exactamente como se ve una aplicación colgada.
            progreso.subtarea(0, 0)
            if not utilizable:
                # Solo se borra lo que no sirve para nada. Borrar aquí un ZIP caducado
                # pero legible —1,3 GB que YA valen— y que luego fallara la descarga
                # dejaría al usuario sin histórico ninguno.
                destino.unlink(missing_ok=True)
            try:
                net.descargar_a_fichero(self._url_zip(anio), destino)
            except (net.ErrorRed, OSError) as exc:
                if not utilizable:
                    # No hay nada que conservar: que lo gestione el pipeline, que
                    # distingue el 404 («ese año no existe») de una avería.
                    raise
                log.warning(
                    "No se ha podido refrescar %s (%s). Se sigue con el que ya había en "
                    "la caché, de hace %.0f h: al año en curso le pueden faltar las "
                    "últimas semanas. Vuelve a lanzar --backfill %s cuando la conexión "
                    "aguante; la descarga se reanuda donde se cortó.",
                    destino.name, exc, _horas_desde_la_descarga(destino) or 0, anio,
                )

        yield from self._leer_zip(destino, anio)

    def cursor_nuevo(self) -> str | None:
        return self._cursor_nuevo

    def frescura(self) -> str | None:
        """El `<updated>` de la cabeza del feed: cuándo publicó PLACSP por última vez.

        Es lo que habría delatado el parón del feed nacional del 30-nov-2026: cada búsqueda
        terminaba bien, con las mismas 183 fichas, y nada decía que no había nada nuevo
        porque la fuente llevaba días sin moverse.
        """
        return self._frescura
