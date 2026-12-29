"""Lo que comparten todas las consultas: el orden de la lista, los estados, las fechas,
el ámbito (perfiles o temática), el SQL de la fecha de fin, la baja por lote, los nombres
de empresa y de procedimiento, las divisiones CPV y las memorias de la Analítica y de las
fichas.
"""

from __future__ import annotations

import json
import re
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime

from .. import categorias, db
from ..model import (ESTADO_ADJUDICADA, ESTADO_ANULADA, ESTADO_FORMALIZADA, ESTADO_PREVIO,
                     ESTADO_RESUELTA, ESTADOS_VIVOS, ORIGEN_FIN_PUBLICADA)


ORDENES = {
    # "Cierran antes" tiene que poner primero lo que cierra pronto y AÚN está
    # abierto. Ordenar solo por días restantes ascendente dejaba arriba lo vencido
    # hace cuatro años, que es lo último que le interesa a nadie.
    # Tres grupos: primero lo abierto con plazo (lo que cierra antes arriba),
    # después lo que no publica plazo, y al final lo vencido. Dentro de lo vencido
    # se invierte el orden: lo que cerró la semana pasada aún sirve para seguir la
    # adjudicación; lo de hace cuatro años no.
    "urgencia": (
        "CASE WHEN orden_urgencia < 0 THEN 2 "
        "     WHEN orden_urgencia = 9999 THEN 1 "
        "     ELSE 0 END ASC, "
        "CASE WHEN orden_urgencia < 0 THEN -orden_urgencia ELSE orden_urgencia END ASC, "
        "puntuacion DESC"
    ),
    "puntuacion": "puntuacion DESC, primera_publicacion DESC",
    # Las dos de fecha ordenan por la PRIMERA publicación del expediente, no por la del
    # anuncio que se enseña. Si fuera por el anuncio, una adjudicación publicada ayer
    # subiría a lo más alto un expediente de junio que ya está cerrado: medido, 5 de las
    # 16 que salían arriba eran eso. Es el mismo criterio con el que la Analítica decide
    # en qué mes «sale» un expediente, y el mismo que enciende la etiqueta «Nueva», así
    # que ordenar por «más recientes» deja justo las nuevas arriba.
    "reciente": "primera_publicacion DESC",
    # El `IS NULL` primero no es adorno: SQLite considera NULL más pequeño que
    # cualquier valor, así que un ASC a secas abre «las más antiguas» con las que no
    # traen fecha de publicación, que no son antiguas sino desconocidas. En DESC caen
    # solas al final y no hace falta.
    "antigua": "primera_publicacion IS NULL, primera_publicacion ASC",
    # Por lo que vale lo que encaja: si de un contrato de 2,1 M€ solo casa el lote de
    # 85.000 €, cuenta como 85.000 € (ver `matching._lotes_que_encajan`).
    "importe": "importe_orden DESC",
}

# El de fábrica es «reciente», y no «urgencia» como lo fue hasta la 1.3.0. Ordenar por
# lo que cierra antes pone arriba plazos que ya no se pueden cazar: lo primero que hay
# que ver al abrir es lo último publicado, que es donde queda margen para preparar una
# oferta. Está escrito aquí, en el respaldo de `bandeja()` y en el `<select>` de la
# interfaz, y los tres tienen que decir lo mismo: un valor por defecto que no coincide
# entre la API y la pantalla es una avería con fecha.
ORDEN_POR_DEFECTO = "reciente"

# Todas las ordenaciones terminan en `l.id`. Sin un criterio único al final, SQLite
# no garantiza el mismo orden entre dos consultas, y con LIMIT/OFFSET eso significa
# que la página 2 puede repetir filas de la página 1 y perder otras. Hay cientos de
# licitaciones empatadas a 3.0 de puntuación, así que no es un caso teórico.
ORDENES = {clave: f"{expr}, l.id ASC" for clave, expr in ORDENES.items()}

# Clave con la que se agrupan los anuncios de un mismo expediente. Los registros
# que vienen de la versión anterior tienen `clave_grupo` a NULL hasta que se
# vuelven a ingerir, y el COALESCE hace que entonces cada uno sea su propio grupo:
# la vista funciona igual, solo que sin agrupar todavía.
_GRUPO = "COALESCE(l.clave_grupo, CAST(l.id AS TEXT))"


# Estados de triaje que mantienen una ficha en la bandeja aunque deje de casar con
# ningún perfil activo.
#
# Marcar algo como «siguiendo» o «presentada» es una decisión explícita, y tiene que
# pesar más que el filtro automático. El caso que lo motiva: al estrechar los perfiles
# —quitando la red amplia de ciberseguridad— se fue de la bandeja un contrato de 6,25 M€
# de Canal de Isabel II que estaba en seguimiento, con 23 días de plazo por delante. La
# fila de `revisiones` seguía ahí, intacta, pero la interfaz no tenía por dónde
# enseñarla: ni el filtro de estado ni la búsqueda libre pasan por fuera de `matches`.
# Ajustar los términos no puede esconderte algo en lo que estás trabajando.
#
# «descartado» NO está aquí a propósito: ahí el filtro y la decisión dicen lo mismo, y
# resucitar lo descartado sería justo el ruido que se venía a quitar.
ESTADOS_PROTEGIDOS = ("siguiendo", "presentada")

# El FROM de la bandeja. Lo comparten la lista y los contadores por el mismo motivo por
# el que comparten `_condiciones()`: cuando cada uno tenía el suyo, acabaron contando
# cosas distintas.
#
# `LEFT JOIN matches` y no `JOIN`: una ficha protegida por su triaje puede no tener
# ninguna coincidencia. Eso deja `perfil`, `puntuacion` y `motivo` a NULL, que es
# exactamente lo que la ficha ya sabe contar —«está en la base pero no casa con ningún
# perfil activo»—.
_DESDE_BANDEJA = """FROM licitaciones l
              LEFT JOIN matches m ON m.licitacion_id = l.id
              LEFT JOIN revisiones r ON r.licitacion_id = l.id"""

_marcas_protegidos = ", ".join("?" * len(ESTADOS_PROTEGIDOS))
# La primera mitad no cambia qué se ve, solo por dónde entra SQLite. Lo visible ya está
# por fuerza en `matches` o en `revisiones` con un estado protegido, pero sin decirlo
# el planificador recorre las 673.755 filas de `licitaciones`. Con un filtro sobre la
# fecha límite tiene que leer cada fila entera, y el contador «coincidencias» sin lo
# vencido tardaba de 1 a 9 s en una base real. Entrando por ahí: 1 ms, y los demás
# contadores bajan de unos 100 ms a lo mismo. Es la misma lección que
# `_entrada_expedientes` en la Analítica. Los estados van escritos y no como `?` porque
# son constantes de este módulo.
_ENTRADA_BANDEJA = (
    "l.id IN (SELECT licitacion_id FROM matches"
    " UNION SELECT licitacion_id FROM revisiones WHERE estado IN ("
    + ", ".join(f"'{e}'" for e in ESTADOS_PROTEGIDOS) + "))"
)
_VISIBLE = (
    f"({_ENTRADA_BANDEJA} AND (m.licitacion_id IS NOT NULL"
    f" OR COALESCE(r.estado, 'nuevo') IN ({_marcas_protegidos})))"
)


# Cuánto tiempo se da por abierta una licitación viva que NO publica fecha límite.
#
# Sin tope, «en plazo» lo era para siempre: en la base real había una en Siguiendo
# publicada hace 683 días, y de las 13 coincidencias vivas sin fecha límite, 11 tenían
# más de medio año —anuncios previos de TED, sobre todo, que nadie cierra—. Medio año es
# lo mismo que ya se daba a una consulta preliminar de mercado sin fecha de cierre en la
# Analítica, y holgado para cualquier plazo de presentación real.
DIAS_ABIERTA_SIN_PLAZO = 180

# Los estados de algo que ya no admite ofertas. Sin fecha límite, una ficha así no está
# «sin vencer»: está cerrada. El caso que lo motiva es el de los contratos basados en un
# acuerdo marco de la Junta de Contratación Centralizada, que PLACSP publica ya resueltos y
# sin plazo —solo ofertan las empresas del acuerdo, por invitación—: de las 19 fichas que
# contaba «sin vencer», 16 eran adjudicaciones así, y solo 3 se podían preparar todavía.
ESTADOS_CERRADOS = (ESTADO_ADJUDICADA, ESTADO_RESUELTA, ESTADO_FORMALIZADA)
_CERRADOS_SQL = ", ".join(f"'{e}'" for e in (*ESTADOS_CERRADOS, ESTADO_ANULADA))

# «El plazo no ha pasado»: la fecha límite es hoy o después, o no la hay, la ficha no está
# cerrada (ver ESTADOS_CERRADOS) y es de los últimos DIAS_ABIERTA_SIN_PLAZO días (sin
# fecha de publicación tampoco, se deja abierta: no hay con qué decir que no). Una sola
# expresión para la Bandeja, sus contadores y la Analítica, por lo mismo que
# `_condiciones()`: cuando cada sitio escribía la suya, acababan contando cosas distintas.
#
# «Hoy», aquí y en todas las consultas, es `date('now', 'localtime')`: sin el segundo es el
# día de UTC, y en España de madrugada todavía es ayer. Lo comprueba `test_dia_local`.
#
# Un anuncio previo, además, deja de estar abierto en cuanto su expediente tiene otro
# anuncio —el de licitación—: desde entonces lo que dice si se puede ofertar es ese, con
# su plazo, y el previo solo anunciaba que llegaría. Sin esto, el previo de junio de la
# «Estrategia de Cultura en Alfabetización mediática y ciberseguridad» de Castilla-La
# Mancha seguía en la Bandeja como abierto y «sin plazo» con el contrato ya adjudicado.
_PLAZO_SIN_VENCER = (
    "(substr(l.fecha_limite_presentacion, 1, 10) >= date('now', 'localtime')"
    " OR (l.fecha_limite_presentacion IS NULL"
    f"     AND COALESCE(l.estado, '') NOT IN ({_CERRADOS_SQL})"
    "     AND (l.fecha_publicacion IS NULL"
    "         OR substr(l.fecha_publicacion, 1, 10) >="
    f"            date('now', 'localtime', '-{DIAS_ABIERTA_SIN_PLAZO} day'))"
    f"     AND NOT (l.estado = '{ESTADO_PREVIO}' AND l.clave_grupo IS NOT NULL"
    "              AND EXISTS (SELECT 1 FROM licitaciones o"
    "                           WHERE o.clave_grupo = l.clave_grupo"
    f"                            AND o.estado != '{ESTADO_PREVIO}'))))"
)


# Cuántos días luce la etiqueta «Nueva». Una semana es lo que tarda alguien en dar una
# vuelta a la bandeja sin sentir que se le ha escapado algo, y coincide con el plazo más
# corto que publica esta administración.
DIAS_NUEVA = 7


def _a_fecha(valor: str | None) -> date | None:
    """Una fecha de la base a `date`, acepte o no hora y zona horaria."""
    if not valor:
        return None
    try:
        return datetime.fromisoformat(valor).date()
    except ValueError:
        try:
            return date.fromisoformat(valor[:10])
        except ValueError:
            return None


def _dias_restantes(limite: str | None) -> int | None:
    fecha = _a_fecha(limite)
    return None if fecha is None else (fecha - date.today()).days


def _dias_desde(publicacion: str | None) -> int | None:
    fecha = _a_fecha(publicacion)
    return None if fecha is None else (date.today() - fecha).days


# Cómo junta la fuente a varias adjudicatarias en un solo campo (lotes, o un acuerdo
# marco con varias empresas). Para las sugerencias se separan; el filtro las encuentra
# igual, porque busca dentro del nombre.
_SEPARADORES_EMPRESAS = re.compile(r"\s*(?:\|\||\s·\s)\s*")


def empresas_en(adjudicatario: str | None) -> list[str]:
    """Las empresas de un campo `adjudicatario`, que puede traer varias.

    Un expediente por lotes, o un acuerdo marco, se adjudica a varias: TED las une con
    « · » y PLACSP también desde la 2.8.0 (antes se quedaba solo con la primera). Sin
    partirlas, «A · B» contaba en los rankings como una empresa más, distinta de A y de B.
    """
    return [p.strip() for p in _SEPARADORES_EMPRESAS.split(adjudicatario or "") if p.strip()]


def _preferencia(con, clave: str) -> str | None:
    fila = con.execute("SELECT valor FROM preferencias WHERE clave = ?", (clave,)).fetchone()
    return fila["valor"] if fila else None


def _marca_visita(con) -> int | None:
    """Último id de licitación visto en la visita anterior.

    Se usa el id y no la hora a propósito: las marcas de tiempo tienen resolución de
    segundo, así que una ingesta que termina en el mismo segundo en que se marca la
    visita dejaría sus licitaciones fuera de las novedades. Los ids son monotónicos
    y no tienen ese problema.
    """
    valor = _preferencia(con, "ultima_visita_id")
    try:
        return int(valor) if valor is not None else None
    except ValueError:
        return None


# Ordenados de más largo a más corto: hay que quitar "s l u" antes de que "s l"
# lo parta por la mitad y deje una "u" suelta.
_SUFIJOS = (
    "sociedad cooperativa", "sociedad limitada", "sociedad anonima",
    "s l u", "s l p", "s l l", "s a u", "s a m", "s coop",
    "s l", "s a", "sau", "slu", "sll", "slp", "sa", "sl", "ute", "sme", "mp",
)


def normalizar_empresa(nombre: str | None) -> str | None:
    """Agrupa variantes de la misma razón social.

    "S2 GRUPO SOLUCIONES DE SEGURIDAD, S.L.U.", "S2 Grupo Soluciones de Seguridad
    S.L.U." y "S2 GRUPO SOLUCIONES DE SEGURIDAD, S.L." son el mismo proveedor y
    aparecían como tres. Sin esto, un ranking de adjudicatarios no sirve para nada.
    """
    if not nombre:
        return None
    import re
    import unicodedata

    t = unicodedata.normalize("NFD", nombre.lower())
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    t = re.sub(r"[.,;:()\"']", " ", t)
    t = re.sub(r"\s+", " ", t).strip()
    for sufijo in _SUFIJOS:
        t = re.sub(rf"(^|\s){re.escape(sufijo)}(\s|$)", " ", t)
    return re.sub(r"\s+", " ", t).strip() or None


def _es_ute(nombre: str) -> bool:
    """Si la adjudicataria es una UTE. Sobre el nombre tal cual y no sobre la clave:
    `normalizar_empresa` quita «UTE» como quita «S.L.»."""
    texto = re.sub(r"[.,;:()\"'\-]", " ", _normalizar_busqueda(nombre))
    return bool(re.search(r"(^|\s)(ute|u\s+t\s+e|union temporal)(\s|$)", texto))


def nombre_de_empresa(variantes) -> str:
    """El nombre que se enseña de una empresa con varias razones sociales: la más larga,
    que suele ser la completa, pero no la de una UTE. Las variantes de la misma empresa
    se juntan también por NIF, y PLACSP publica a veces la UTE con el NIF de una de sus
    socias: Telefónica salía en «Toda la IT» como «UTE Telefonica Soluciones…», y al
    marcarla como partner se guardaba la UTE y no ella."""
    variantes = list(variantes)
    return max(variantes, key=lambda v: (not _es_ute(v), len(v)))


def nombre_para_marcar(veces: dict[str, int]) -> str:
    """El nombre con el que se guarda una empresa al marcarla: el que más se publica, y no
    el de `nombre_de_empresa`. `veces`: cuántos anuncios trae cada razón social.

    El más largo depende del ámbito y a veces es una rareza de cuatro anuncios: guardada
    como «INETUM ESPAÑA, S.A. (IECISA-…-EMPRESA EXTINGUIDA)», no se la reconocía en los
    cientos que la llaman «INETUM ESPAÑA, S.A.»."""
    return max(veces, key=lambda v: (not _es_ute(v), veces[v], len(v), v))


# Un NIF de verdad tiene nueve caracteres. Los hay de relleno («0», «-»), que juntarían a
# quienes no tienen nada que ver.
LARGO_NIF = 9


# --- Partners ---------------------------------------------------------------------
#
# Se reconocen por la razón social normalizada, como los favoritos, y también dentro de
# una UTE: «UTE TRC INFORMATICA - GRUPALIA» es «trc informatica - grupalia», y ahí está
# «trc informatica» como palabras enteras. Medias palabras no: «trc» no es «trc bat».


def claves_partner(con) -> list[tuple[str, str]]:
    """Los partners como `(clave, nombre)`, para `partner_de`."""
    return [(f[0], f[1]) for f in con.execute("SELECT clave, nombre FROM partners")]


_SEPARA_PALABRAS = re.compile(r"[\s-]+")
# La coletilla de las sociedades de un solo socio, que cada anuncio pone o no: marcada como
# partner «Telefónica Soluciones… S.A. SOCIEDAD UNIPERSONAL», no se la reconocía en los que
# la escriben sin ella, que son casi todos (medido: 47 contratos en vez de 356). No va
# en `_SUFIJOS` porque cambiaría la clave con la que están guardados partners y favoritos.
_UNIPERSONAL = re.compile(r"\b(?:sociedad )?unipersonal\b")


def _palabras_empresa(clave: str) -> str:
    # El guion de las UTE separa como un espacio; los bordes, para buscar palabras enteras.
    # Sin la expresión dentro de la f-string: con barra invertida no compila antes de 3.12.
    # Si solo era la coletilla, se deja: vacía casaría con todas.
    palabras = _SEPARA_PALABRAS.sub(" ", _UNIPERSONAL.sub(" ", clave)).strip() or clave
    return f" {palabras} "


def partners_de(adjudicatario: str | None, partners: list[tuple[str, str]],
                _claves: dict | None = None) -> list[str]:
    """Los nombres de los partners que están entre las adjudicatarias (en una UTE o un
    contrato por lotes puede haber más de uno), en el orden en que salen.

    `_claves` guarda las normalizaciones entre llamadas: son veinte expresiones regulares
    por nombre, y Vencimientos pasa por miles.
    """
    if not adjudicatario or not partners:
        return []
    salida: list[str] = []
    for nombre in empresas_en(adjudicatario):
        if _claves is not None and nombre in _claves:
            clave = _claves[nombre]
        else:
            clave = normalizar_empresa(nombre)
            if _claves is not None:
                _claves[nombre] = clave
        if not clave:
            continue
        texto = _palabras_empresa(clave)
        for clave_partner, nombre_partner in partners:
            if nombre_partner not in salida and _palabras_empresa(clave_partner) in texto:
                salida.append(nombre_partner)
    return salida


def partner_de(adjudicatario: str | None, partners: list[tuple[str, str]],
               _claves: dict | None = None) -> str | None:
    """El nombre del partner que está entre las adjudicatarias, o None."""
    return next(iter(partners_de(adjudicatario, partners, _claves)), None)


# --- El importe que se enseña ---------------------------------------------------
#
# El presupuesto base de licitación, sin IVA, siempre que se publique: es el dinero de este
# contrato. El valor estimado suma prórrogas y modificaciones posibles, y enseñarlo como
# «Importe» hacía pasar por 139.503 € un contrato de 68.050 €. Va al lado, con su nombre.
#
# TED no publica presupuesto base: su `importe_sin_iva` es el valor total del anuncio, que
# en una adjudicación es lo adjudicado. Si el mismo expediente está en PLACSP o en Cataluña
# se toma el de allí, y el mayor, porque un acuerdo marco trae además uno por lote.
#
# Se calcula al consultar y no se guarda: `importe_referencia` sigue siendo la cifra de las
# reglas y de la unión de anuncios (ver `model.Licitacion.importe_referencia`).
PRESUPUESTO_SQL = """(CASE
    WHEN l.fuente <> 'ted' THEN CASE WHEN l.importe_sin_iva > 0 THEN l.importe_sin_iva END
    WHEN l.clave_grupo IS NOT NULL THEN (
        SELECT MAX(pb.importe_sin_iva) FROM licitaciones pb
         WHERE pb.clave_grupo = l.clave_grupo AND pb.fuente <> 'ted'
           AND pb.importe_sin_iva > 0)
    END)"""
IMPORTE_SQL = f"COALESCE({PRESUPUESTO_SQL}, l.importe_referencia)"
# Lo que vale un contrato ya adjudicado: lo adjudicado y, si no se publica, el presupuesto.
# Aquí TED se queda con lo suyo, que en sus adjudicaciones es justo lo adjudicado.
IMPORTE_CONTRATO_SQL = """COALESCE(l.importe_adjudicacion,
    CASE WHEN l.fuente <> 'ted' AND l.importe_sin_iva > 0 THEN l.importe_sin_iva END,
    l.importe_referencia)"""


def anotar_presupuesto(con, items: list[dict]) -> list[dict]:
    """Deja en `importe_referencia` de cada tarjeta el importe que se enseña, y pone
    `presupuesto_base` (None si no se conoce) y `otro_importe`: `{"etiqueta", "valor"}` de
    la otra cifra publicada, si la hay y es distinta.

    Lee de la base lo que necesita, como `anotar_llego_cerrada`: cada pestaña monta sus
    tarjetas con columnas distintas.
    """
    importes: dict[int, sqlite3.Row] = {}
    for tanda in db._por_tandas([it["id"] for it in items if it.get("id") is not None]):
        for f in con.execute(
                f"""SELECT l.id, l.fuente, l.importe_sin_iva, l.valor_estimado,
                           l.importe_referencia, {PRESUPUESTO_SQL} AS base
                      FROM licitaciones l
                     WHERE l.id IN ({", ".join("?" * len(tanda))})""", tanda):
            importes[f["id"]] = f
    for it in items:
        it["presupuesto_base"] = it["otro_importe"] = None
        f = importes.get(it.get("id"))
        if f is None:
            continue
        base = it["presupuesto_base"] = f["base"]
        it["importe_referencia"] = f["importe_referencia"] if base is None else base
        if base is None:
            continue
        etiqueta, otro = "Valor estimado", f["valor_estimado"]
        if not otro and f["fuente"] == "ted":
            etiqueta, otro = "Importe en TED", f["importe_sin_iva"]
        if otro and abs(otro - base) >= 1:
            it["otro_importe"] = {"etiqueta": etiqueta, "valor": otro}
    return items


def anotar_partners(con, items: list[dict], campo: str = "adjudicatario") -> list[dict]:
    """Pone en cada item `partner`: el nombre del partner que lo ganó, o None."""
    partners = claves_partner(con)
    claves: dict = {}
    for it in items:
        it["partner"] = partner_de(it.get(campo), partners, claves)
    return items


# Ventana de vencimiento. La fecha de fin es la publicada o, si no hay, la estimada (ver
# `model.fin_estimado`): es lo que hace que un contrato del feed de plataformas agregadas
# —que no publica la adjudicación— entre en las ventanas.
#
# Sin `substr()`: el `+1 day` del extremo superior es lo que conserva su semántica,
# porque las fechas pueden traer hora: '2027-02-11T10:00' vence el 11 de febrero y tiene
# que entrar en la ventana que acaba ese día. El `>=` de hoy descarta además los nulos por
# sí solo.
#
# Antes la columna se comparaba desnuda para que SQLite usara `idx_lic_fin`: cuando las
# ventanas se contaban sobre la tabla entera, envolverla costaba 4,7 s la lista y 19,2 s
# las cuatro ventanas. Hoy las dos consultas que usan la ventana entran por `matches` o
# `categorias` (ver `_entrada_expedientes`) y la comprueban fila a fila sobre unos miles,
# así que el COALESCE no cuesta nada: 1 ms medido sobre la base real, igual que desnuda.
FIN_SQL = "COALESCE(l.fecha_fin_prevista, l.fecha_fin_estimada)"
ORIGEN_FIN_SQL = (f"CASE WHEN l.fecha_fin_prevista IS NOT NULL THEN '{ORIGEN_FIN_PUBLICADA}'"
                  " ELSE l.fin_origen END")
BASE_FIN_SQL = "CASE WHEN l.fecha_fin_prevista IS NULL THEN l.fin_base END"

# Los CPV que son literalmente el producto, no una familia donde podría caer. Se sacan
# aparte porque son los únicos sobre los que merece la pena afinar los términos.
CPV_DEL_PRODUCTO = {
    "79417000": "consultoría de seguridad",
    "80510000": "formación especializada",
    "80500000": "servicios de formación",
}

# La fuente catalana publica el procedimiento en catalán, así que sin esto «Obert» y
# «Abierto» salen como dos barras distintas de lo que es el mismo procedimiento. La clave
# va en minúsculas porque es como se compara; el valor es lo que se pinta. Se traduce al
# leer y no al guardar: así vale también para lo que ya estaba descargado.
PROCEDIMIENTOS_EN_CASTELLANO = {
    "obert": "Abierto",
    "obert simplificat": "Abierto simplificado",
    "obert simplificat abreujat": "Abierto simplificado abreviado",
    # El código que PLACSP estrenó en noviembre de 2026: lo descargado antes de que el radar
    # lo conociera está guardado como «14» (ver `PROCEDIMIENTOS` en radar/sources/placsp.py).
    "14": "Abierto simplificado abreviado",
    "restringit": "Restringido",
    "negociat sense publicitat": "Negociado sin publicidad",
    "negociat amb publicitat": "Negociado con publicidad",
    "contracte menor": "Contrato menor",
    "normes internes": "Normas internas",
    "altres procediments segons instruccions internes": "Normas internas",
    "adjudicacions directes no menors": "Adjudicación directa no menor",
    "altres": "Otros",
}
# Un código que la fuente aún no explica: PLACSP va por números y los anuncios viejos de TED
# mezclan números y letras.
_CODIGO_SUELTO = re.compile(r"\d{1,3}|[A-Z]")


def _condicion_viva() -> tuple[str, list]:
    """«Está en plazo»: estado vivo Y fecha límite sin vencer.

    Extraída porque la comparten el bloque de cartera y el de comunidades activas, y son
    exactamente las dos condiciones de `_condiciones(solo_vivas=True)`. Si cada bloque la
    escribe por su cuenta, uno se deja la mitad y la pestaña empieza a contar una cosa
    distinta de la cabecera: es justo el fallo que `_condiciones` existe para no repetir.
    """
    marcas = ", ".join("?" * len(ESTADOS_VIVOS))
    return f"l.estado IN ({marcas}) AND {_PLAZO_SIN_VENCER}", sorted(ESTADOS_VIVOS)


@dataclass(frozen=True)
class Ambito:
    """Sobre qué se calcula la Analítica o el ranking: los perfiles, o una temática.

    Sin nada, son todos los perfiles, que es lo que fue siempre. Con `perfil`, uno de
    ellos. Con `categoria`, una temática del mercado (ver `radar/categorias.py`) —case o
    no con los perfiles, porque la pregunta ahí es cómo es ese mercado, no qué te ha
    traído el radar—, o `it` para todas juntas.

    `resto` no se admite a propósito: son unas 625.000 fichas de obras, limpieza y
    suministros, la primera Analítica tardaría decenas de segundos y no diría nada del
    mercado que interesa aquí.
    """

    perfil: str | None = None
    categoria: str | None = None

    @classmethod
    def de(cls, perfil: str | None = None, categoria: str | None = None) -> "Ambito":
        if categoria and categoria not in categorias.AMBITOS_ANALITICA:
            raise ValueError(f"temática desconocida o no analizable: {categoria}")
        return cls(perfil=None if categoria else (perfil or None),
                   categoria=categoria or None)

    @property
    def mercado(self) -> bool:
        return self.categoria is not None

    @property
    def etiqueta(self) -> str:
        if self.categoria:
            return categorias.NOMBRES[self.categoria]
        return self.perfil or "Todos los perfiles"

    def fichas(self) -> tuple[str, list]:
        """Un SELECT con una fila por ficha del ámbito: `lid` y su puntuación `punt`.

        La puntuación solo existe para los perfiles; en una temática va a NULL, y los
        bloques que dependen de ella (la cartera) no se calculan.
        """
        if self.categoria == categorias.TODA_LA_IT:
            claves = list(categorias.POR_CLAVE)
            marcas = ", ".join("?" * len(claves))
            return (f"SELECT licitacion_id AS lid, NULL AS punt FROM categorias"
                    f" WHERE categoria IN ({marcas}) GROUP BY licitacion_id", claves)
        if self.categoria:
            return ("SELECT licitacion_id AS lid, NULL AS punt FROM categorias"
                    " WHERE categoria = ?", [self.categoria])
        sub = "SELECT licitacion_id AS lid, MAX(puntuacion) AS punt FROM matches"
        params: list = []
        if self.perfil:
            sub += " WHERE perfil = ?"
            params.append(self.perfil)
        return sub + " GROUP BY licitacion_id", params


def _entrada_expedientes(ambito: Ambito | None = None,
                         joins: str = "") -> tuple[str, list]:
    """El FROM/WHERE que comparten todos los bloques de la Analítica.

    Está extraído por el mismo motivo que `_condiciones`: si cada bloque escribe su
    propia entrada, uno se deja el `!= 'descartado'` o el filtro de perfil y la pestaña
    empieza a contradecirse consigo misma.

    La forma importa tanto como el contenido. Entrar por `(SELECT ... FROM matches)` hay
    que escribirlo: confiado al planificador, cualquier filtro de fecha en el WHERE le
    hace preferir `idx_lic_pub` y recorrer las 673.755 licitaciones en vez de las 3.705
    de `matches`. Y el perfil va dentro de ese subquery para que siga entrando por ahí.
    Con una temática es lo mismo, entrando por `categorias` e `idx_cat_categoria`: son
    unos miles de fichas por temática y 84.000 en toda la IT.

    La puntuación se pre-agrega aquí (`MAX(puntuacion) GROUP BY licitacion_id`) y no con
    un `MAX(m.puntuacion)` sobre el cruce: así un expediente que casa con dos perfiles no
    duplica filas.

    `joins` existe para el único bloque que necesita una tercera tabla —el del ciclo, que
    lee `licitaciones_versiones`—. Se pasa en lugar de duplicar la entrada porque duplicarla
    es exactamente cómo un bloque se deja el `!= 'descartado'` y empieza a contar de más.
    """
    sub, params = (ambito or Ambito()).fichas()
    return (
        f" FROM ({sub}) mm"
        " JOIN licitaciones l ON l.id = mm.lid"
        " LEFT JOIN revisiones r ON r.licitacion_id = l.id"
        f"{joins}"
        " WHERE COALESCE(r.estado, 'nuevo') != 'descartado'"
    ), params


def _mediana(valores: list) -> float | None:
    """La mediana de una lista YA ORDENADA. SQLite no la trae y `statistics` no se usa.

    Se da la mediana y nunca la media: sobre los importes reales la media son 4.052.863 €
    y la mediana 169.288 €, veinticuatro veces menos, porque cinco contratos son el 52%
    de la suma. Publicar la media sería dar por normal lo que es excepcional.
    """
    if not valores:
        return None
    mitad = len(valores) // 2
    if len(valores) % 2:
        return float(valores[mitad])
    return (valores[mitad - 1] + valores[mitad]) / 2


# Nombre en castellano de las divisiones CPV que aparecen en este nicho. No es la lista
# oficial completa —son 45 divisiones— sino las que salen de verdad; el resto cae en
# «otros», que es más honesto que enseñar un código a pelo.
DIVISIONES_CPV = {
    "72": "servicios de TI",
    "48": "paquetes de software",
    "79": "servicios para empresas y seguridad",
    "80": "enseñanza y formación",
    "30": "equipos de oficina e informática",
    "32": "equipos de telecomunicaciones",
    "50": "reparación y mantenimiento",
    "64": "servicios de telecomunicaciones",
    "71": "arquitectura e ingeniería",
    "35": "seguridad y defensa",
    "51": "servicios de instalación",
    "75": "administración pública",
    "98": "otros servicios",
}


# `raw` solo de los anuncios con varios lotes, que son los únicos que lo necesitan para la
# baja (ver `_par_de_baja`): en los demás sería leer y devolver un JSON para nada.
_RAW_SI_LOTES = ("CASE WHEN COALESCE(json_array_length(l.raw, '$.lotes'), 0) > 1"
                 " THEN l.raw END")


def _importe_lote(valor) -> float | None:
    try:
        v = float(valor)
    except (TypeError, ValueError):
        return None
    return v if v > 0 else None


def _par_de_baja(pres, adj, raw_lotes) -> tuple | None:
    """El par (presupuesto, adjudicación) con el que se mide la baja, o None si no lo hay.

    Con un solo lote —y en TED y Cataluña, que publican una fila por lote— es el de la
    fila. Con varios lotes de PLACSP, antes de la 2.9.0 la fila guardaba el ganador y el
    importe del PRIMER lote, que se comparaba con el presupuesto de todos: medido sobre
    la base, el 62 % de esos pares daba más de un 50 % de baja, y los que no, una baja
    inflada que sí pasaba el filtro. Desde la 2.9.0 se guarda el resultado de cada lote
    (`raw.adjudicaciones`) y se usa:

    - todos los lotes adjudicados: lo adjudicado en total contra el presupuesto total;
    - alguno desierto: solo los adjudicados, contra la suma de SUS presupuestos, si todos
      lo publican;
    - sin ese detalle (lo descargado antes) o sin el presupuesto de algún lote adjudicado:
      no se cuenta.

    Del importe de cada lote, el mayor publicado, como `placsp.resumir_adjudicaciones`:
    un acuerdo marco con varias empresas en el mismo lote repite su importe en cada una.

    Es la regla de la Analítica, de las fichas y de `bajas.py`: si un día cambia, cambia
    en los tres sitios a la vez.
    """
    if not raw_lotes:
        return pres, adj
    try:
        raw = json.loads(raw_lotes)
    except (TypeError, ValueError):
        return None
    lotes = raw.get("lotes") or []
    resultados = raw.get("adjudicaciones") or []
    adjudicado: dict = {}
    for r in resultados:
        importe = _importe_lote(r.get("importe"))
        if (r.get("lote") is not None and importe is not None
                and (r.get("adjudicatario") or "").strip()):
            adjudicado[r["lote"]] = max(adjudicado.get(r["lote"], 0.0), importe)
    if not lotes or not adjudicado:
        return None
    presupuestos = {lote.get("lote"): _importe_lote(lote.get("importe")) for lote in lotes}
    if set(presupuestos) <= set(adjudicado):
        return pres, sum(adjudicado.values())
    if all(presupuestos.get(lote) for lote in adjudicado):
        return sum(presupuestos[lote] for lote in adjudicado), sum(adjudicado.values())
    return None


def _divisiones_cpv(propios: set) -> set:
    return {c[:2] for c in propios}


def _codigos_cpv(propios: set) -> set:
    return {c.split("-")[0] for c in propios}


def _nombre_procedimiento(crudo: str | None) -> str | None:
    """El procedimiento como se pinta: en castellano, o None si la fuente no lo publica."""
    crudo = (crudo or "").strip()
    if not crudo:
        return None
    nombre = PROCEDIMIENTOS_EN_CASTELLANO.get(crudo.lower())
    if nombre is None and _CODIGO_SUELTO.fullmatch(crudo):
        return f"Otro (código {crudo})"
    return nombre or crudo


# Lo calculado, guardado hasta que la base cambie. NO es una caché por tiempo: un TTL
# pagaría el recálculo sin motivo y no lo pagaría cuando de verdad hace falta.
#
# Existe porque la primera visita cuesta ~970 ms y las siguientes 110: los 860 ms de
# diferencia son caché de página del sistema operativo —los 6.603 registros de versiones
# que toca el perfil están dispersos en un fichero de 3,4 GB—, no plan de ejecución. La
# misma consulta pasa de 881 ms a 14 ms en la segunda vuelta con el mismo plan, así que no
# hay SQL que lo arregle.
#
# El servidor es multihilo y esto se comparte entre hilos sin cerrojo: lo peor que puede
# pasar es que dos peticiones simultáneas calculen lo mismo, que cuesta un segundo y no
# corrompe nada.
_MEMO: dict = {}
_MEMO_MAXIMO = 16


def _firma_de_la_base(con) -> tuple:
    """Lo que tiene que cambiar para que la Analítica cambie. Cuesta 1,5 ms.

    Cuatro cosas pueden mover estas cifras y solo cuatro: que entren licitaciones nuevas,
    que se reevalúen los perfiles, que el usuario tríe algo y que cambien las reglas de
    las temáticas —lo que reclasifica la base sin que entre ni una ficha—. Una columna
    por cada una.
    """
    return tuple(con.execute(
        "SELECT (SELECT MAX(id) FROM licitaciones),"
        "       (SELECT COUNT(*) FROM matches),"
        "       (SELECT MAX(actualizado_en) FROM revisiones),"
        "       (SELECT valor FROM preferencias WHERE clave = ?)",
        (categorias.CLAVE_VERSION,)).fetchone())

# Aparte de `_MEMO` para no echar de allí la Analítica al abrir unas cuantas fichas.
_MEMO_FICHAS: dict = {}
_MEMO_FICHAS_MAXIMO = 32


def _memo_fichas(con, clave: tuple, calcular):
    clave = (_firma_de_la_base(con), *clave)
    if clave not in _MEMO_FICHAS:
        if len(_MEMO_FICHAS) >= _MEMO_FICHAS_MAXIMO:
            _MEMO_FICHAS.clear()
        _MEMO_FICHAS[clave] = calcular()
    return _MEMO_FICHAS[clave]


def _anuncios_del_ambito(con, ambito: Ambito | None, condicion: str = "",
                         params: tuple = ()) -> list:
    """Todos los anuncios del ámbito, con lo que necesitan las fichas, en una pasada.

    Entra por `_entrada_expedientes`, como la Analítica: la misma regla de lo descartado y
    del perfil, y entrando por `matches` o `categorias` en lugar de por las 673.755 filas.
    """
    entrada, p_entrada = _entrada_expedientes(ambito)
    viva, p_viva = _condicion_viva()
    return con.execute(
        f"SELECT l.id, {_GRUPO} AS g, l.organo, l.nif_organo, l.ccaa, l.objeto,"
        " l.fuente, l.estado, l.procedimiento,"
        " l.fecha_publicacion, l.fecha_limite_presentacion, l.adjudicatario,"
        " l.nif_adjudicatario,"
        " l.importe_adjudicacion, l.importe_referencia, l.importe_sin_iva,"
        " l.fecha_adjudicacion, l.fecha_fin_prevista,"
        f" {FIN_SQL} AS fecha_fin, {ORIGEN_FIN_SQL} AS fin_origen,"
        f" {BASE_FIN_SQL} AS fin_base, l.duracion_meses,"
        " l.peso_precio, l.peso_tecnico, l.peso_subjetivo,"
        " l.num_ofertas, l.oferta_mas_baja, l.oferta_mas_alta,"
        " l.ofertas_pyme, l.adjudicatario_pyme,"
        " l.organo_telefono, l.organo_email, l.organo_web, l.organo_perfil_url,"
        " l.prorroga_texto, l.prorroga_meses,"
        " l.nivel_admin, l.organo_padre, l.dir3,"
        f" {_RAW_SI_LOTES} AS raw_lotes,"
        f" CASE WHEN {viva} THEN 1 ELSE 0 END AS viva"
        f"{entrada}{condicion}",
        [*p_viva, *p_entrada, *params],
    ).fetchall()


def _importe(f) -> float | None:
    v = f["importe_adjudicacion"]
    return v if v is not None else f["importe_referencia"]


def _por_expediente(filas) -> list[dict]:
    """Los anuncios juntados en expedientes, con lo que de cada uno cuentan las fichas.

    Cada cifra sale del anuncio que la Analítica usa para ella: el importe, el mayor; el
    plazo, del primero; la baja, de la adjudicación más reciente con los dos importes.
    """
    grupos: dict = {}
    for f in filas:
        grupos.setdefault(f["g"], []).append(f)
    salida = []
    for g, anuncios in grupos.items():
        primero = min(anuncios, key=lambda f: (f["fecha_publicacion"] or "9999", f["id"]))
        ultimo = max(anuncios, key=lambda f: (f["fecha_publicacion"] or "", f["id"]))
        importes = [i for i in map(_importe, anuncios) if i is not None]
        con_ambos = [f for f in anuncios
                     if (f["importe_sin_iva"] or 0) > 0 and (f["importe_adjudicacion"] or 0) > 0]
        par = max(con_ambos, key=lambda f: (f["fecha_adjudicacion"] or "", -f["id"]),
                  default=None)
        salida.append({
            "g": g,
            "id": ultimo["id"],
            "anuncios": len(anuncios),
            "primera_publicacion": primero["fecha_publicacion"],
            "mes": (primero["fecha_publicacion"] or "")[:7] or None,
            "imp": max(importes) if importes else None,
            "viva": any(f["viva"] for f in anuncios),
            "plazo": (primero["fecha_publicacion"], primero["fecha_limite_presentacion"])
                     if primero["fecha_publicacion"] and primero["fecha_limite_presentacion"]
                     else None,
            "baja": _par_de_baja(par["importe_sin_iva"], par["importe_adjudicacion"],
                                 par["raw_lotes"]) if par else None,
            "adjudicados": [f for f in anuncios if f["adjudicatario"]],
            "anuncios_filas": anuncios,
        })
    return salida


def _mediana_redondeada(valores, decimales=0):
    m = _mediana(valores)
    if m is None:
        return None
    return round(m, decimales) if decimales else round(m)


def _normalizar_busqueda(texto: str | None) -> str:
    import unicodedata

    t = unicodedata.normalize("NFD", (texto or "").lower())
    return "".join(c for c in t if unicodedata.category(c) != "Mn").strip()
