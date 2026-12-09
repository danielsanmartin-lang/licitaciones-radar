"""Consultas de lectura para la bandeja y el export.

Se aísla del servidor para poder probarlas sin levantar HTTP.
"""

from __future__ import annotations

import json
import re
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from . import categorias, db, enlaces
from .model import (ESTADO_ADJUDICADA, ESTADO_ANULADA, ESTADO_EVALUACION,
                    ESTADO_FORMALIZADA, ESTADO_PREVIO, ESTADO_PUBLICADA,
                    ESTADO_RESUELTA, ESTADOS_VIVOS, ORIGEN_FIN_APROXIMADA,
                    ORIGEN_FIN_ESTIMADA, ORIGEN_FIN_PUBLICADA, normalizar)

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
# Un anuncio previo, además, deja de estar abierto en cuanto su expediente tiene otro
# anuncio —el de licitación—: desde entonces lo que dice si se puede ofertar es ese, con
# su plazo, y el previo solo anunciaba que llegaría. Sin esto, el previo de junio de la
# «Estrategia de Cultura en Alfabetización mediática y ciberseguridad» de Castilla-La
# Mancha seguía en la Bandeja como abierto y «sin plazo» con el contrato ya adjudicado.
_PLAZO_SIN_VENCER = (
    "(substr(l.fecha_limite_presentacion, 1, 10) >= date('now')"
    " OR (l.fecha_limite_presentacion IS NULL"
    f"     AND COALESCE(l.estado, '') NOT IN ({_CERRADOS_SQL})"
    "     AND (l.fecha_publicacion IS NULL"
    f"         OR substr(l.fecha_publicacion, 1, 10) >= date('now', '-{DIAS_ABIERTA_SIN_PLAZO} day'))"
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


_RE_PALABRA = re.compile(r"\w+", re.UNICODE)
_RE_TOKENS_FTS = re.compile(r'-?"[^"]*"|\S+')


def consulta_fts(texto: str | None) -> str | None:
    """Lo escrito en la caja de búsqueda, convertido en una consulta FTS5 que no falla.

    Tolera códigos de expediente con guiones/barras/puntos («EXP-2024/001», «S.L.»,
    «ciber-seguridad»), comillas sin cerrar y símbolos sueltos sin lanzar errores de
    sintaxis, a la vez que admite operadores útiles:

    - Frase exacta entre comillas cerradas: `"seguridad gestionada"` -> `"seguridad gestionada"`
    - Alternativa explícita `OR`: `phishing OR smishing` -> `"phishing"* OR "smishing"*`
    - Exclusión con guion delante (si hay al menos un término positivo):
      `ciberseguridad -limpieza` -> `"ciberseguridad"* NOT "limpieza"*`
    - Trozos normales con signos internos (`EXP-2024/001`): frase con prefijo `"EXP 2024 001"*`
    """
    if not texto:
        return None
    tokens = _RE_TOKENS_FTS.findall(texto)
    # Secuencia estructurada de elementos: ("OR",) o ("TERM", expr) o ("NOT", expr).
    elementos: list[tuple[str, str]] = []
    for tok in tokens:
        if tok == "OR":
            elementos.append(("OR", "OR"))
            continue
        if tok in ("AND", "NOT"):
            # Palabras reservadas de FTS5 sin sentido como operador explícito aquí:
            # se tratan como literales solo si no son ruido; si alguien escribe
            # «ciber AND datos», `AND` es implícito en FTS5 así que ignorarlo funciona mejor.
            continue
        es_neg = tok.startswith("-") and len(tok) > 1
        cuerpo = tok[1:] if es_neg else tok
        es_frase_exacta = len(cuerpo) >= 2 and cuerpo.startswith('"') and cuerpo.endswith('"')
        palabras = _RE_PALABRA.findall(cuerpo)
        if not palabras:
            continue
        expr = '"' + " ".join(palabras) + ('"' if es_frase_exacta else '"*')
        elementos.append(("NOT" if es_neg else "TERM", expr))

    if not any(tipo == "TERM" for tipo, _ in elementos):
        # Si solo había negaciones (p. ej. «-algo» suelto), FTS5 no permite NOT sin
        # término positivo: lo tratamos como búsqueda literal de «algo».
        positivos = [expr for tipo, expr in elementos if tipo == "NOT"]
        return " ".join(positivos) or None

    salida: list[str] = []
    positivos_vistos = False
    pendientes_not: list[str] = []
    i = 0
    while i < len(elementos):
        tipo, expr = elementos[i]
        if tipo == "OR":
            # `OR` solo tiene sentido entre dos términos positivos.
            if salida and salida[-1] != "OR":
                # Busca si viene otro TERM a continuación (no fin ni otro OR ni NOT).
                if i + 1 < len(elementos) and elementos[i + 1][0] == "TERM":
                    salida.append("OR")
        elif tipo == "TERM":
            salida.append(expr)
            positivos_vistos = True
        elif tipo == "NOT":
            if positivos_vistos:
                salida.append(f"NOT {expr}")
            else:
                pendientes_not.append(expr)
        i += 1
    for expr in pendientes_not:
        salida.append(f"NOT {expr}")
    return " ".join(salida) or None


def _condiciones(
    con: sqlite3.Connection,
    *,
    perfil: str | None = None,
    estado_revision: str | None = None,
    solo_vivas: bool = True,
    cierran_en_dias: int | None = None,
    ccaa: str | None = None,
    fuente: str | None = None,
    importe_min: float | None = None,
    busqueda: str | None = None,
    solo_novedades: bool = False,
    con_plazo: bool = False,
    sin_vencidas: bool = False,
    solo_casan: bool = False,
    puntuacion_min: float | None = None,
    cerradas: bool = False,
    fase: str | None = None,
    organo: str | None = None,
    empresa: str | None = None,
    cpv: str | None = None,
    procedimiento: str | None = None,
    publicada_desde: str | None = None,
    publicada_hasta: str | None = None,
    importe_max: float | None = None,
    sda: str | None = None,
    nivel_admin: str | None = None,
    por_lote: bool = False,
) -> tuple[list[str], list]:
    """Construye el WHERE de la bandeja. Lo comparten la lista y los contadores.

    Los siete últimos son los de «Más filtros» (ver `_condiciones_mas_filtros`).

    Los cuatro últimos son los de «Qué tengo de verdad hoy» (Analítica): cada cifra y
    cada tramo de su barra llevan a la bandeja con exactamente esas fichas, y para que
    el número cuadre se calculan con la misma entrada que el bloque
    (`_entrada_expedientes`), no con una parecida. `solo_casan` deja fuera lo que sigues
    sin que case ya con ningún perfil, que el bloque no cuenta.

    Está extraído a propósito: los contadores de la cabecera tenían sus propias
    consultas y acabaron contando otra cosa que la lista (decían 945 sin revisar
    donde la lista mostraba 57). Con un solo sitio donde se deciden los filtros,
    no pueden volver a divergir.
    """
    where = ["1=1"]
    params: list = []

    if perfil:
        where.append("m.perfil = ?")
        params.append(perfil)
    if estado_revision:
        where.append("COALESCE(r.estado, 'nuevo') = ?")
        params.append(estado_revision)
    else:
        # Por defecto, lo descartado no estorba.
        where.append("COALESCE(r.estado, 'nuevo') != 'descartado'")
    if solo_vivas:
        # "Abierta" son dos condiciones, no una: que el estado siga vivo Y que el
        # plazo no haya pasado. Hay licitaciones catalanas en estado "publicada"
        # con fecha límite de hace cuatro años; filtrar solo por estado las colaba. Y
        # lo que no publica fecha límite caduca a los DIAS_ABIERTA_SIN_PLAZO.
        marcas = ", ".join("?" * len(ESTADOS_VIVOS))
        where.append(f"l.estado IN ({marcas})")
        params.extend(sorted(ESTADOS_VIVOS))
        where.append(_PLAZO_SIN_VENCER)
    if cierran_en_dias is not None:
        where.append(
            "substr(l.fecha_limite_presentacion, 1, 10) "
            "BETWEEN date('now') AND date('now', ?)"
        )
        params.append(f"+{int(cierran_en_dias)} day")
    if con_plazo:
        # «Ocultar sin plazo»: lo que no publica fecha límite no se puede preparar con
        # calendario, y en una base real son casi la cuarta parte de lo sin revisar.
        where.append("l.fecha_limite_presentacion IS NOT NULL")
    if sin_vencidas:
        # La mitad del plazo de `solo_vivas`, sin la del estado: lo que publica fecha y ya
        # la ha pasado fuera, y lo que no publica fecha se queda mientras no tenga más de
        # DIAS_ABIERTA_SIN_PLAZO. Es lo que cuenta el contador «sin vencer», que con lo
        # vencido decía 412 donde había 101 que todavía se podían mirar.
        where.append(_PLAZO_SIN_VENCER)
    if ccaa:
        where.append("l.ccaa = ?")
        params.append(ccaa)
    if fuente:
        where.append("l.fuente LIKE ?")
        params.append(f"{fuente}%")
    importe = _IMPORTE_POR_LOTE if por_lote else "l.importe_referencia"
    if importe_min:
        where.append(f"{importe} >= ?")
        params.append(importe_min)
    consulta = consulta_fts(busqueda)
    if consulta:
        where.append(
            "l.id IN (SELECT rowid FROM licitaciones_fts WHERE licitaciones_fts MATCH ?)"
        )
        params.append(consulta)
    if solo_novedades:
        marca = _marca_visita(con)
        if marca is not None:
            where.append("l.id > ?")
            params.append(marca)
    if solo_casan:
        where.append("m.licitacion_id IS NOT NULL")
    if puntuacion_min is not None:
        # Estricto, como `lista_corta` en la cartera: «más de 5,0».
        where.append("m.puntuacion > ?")
        params.append(float(puntuacion_min))
    if cerradas or fase:
        # Por expediente, no por anuncio: el subquery tiene su propio `l` y devuelve los
        # grupos que cumplen; fuera solo se mira si el de la fila está entre ellos.
        entrada, p_entrada = _entrada_expedientes(Ambito.de(perfil=perfil))
        if cerradas:
            # Ningún anuncio del expediente está en plazo: es «coincidencias» menos «con
            # plazo abierto», con las mismas dos condiciones (`_condicion_viva`).
            viva, p_viva = _condicion_viva()
            where.append(f"{_GRUPO} NOT IN (SELECT {_GRUPO} {entrada} AND {viva})")
            params.extend(p_entrada + p_viva)
        if fase:
            # El estado del anuncio más reciente del expediente: el de la barra.
            cond, p_fase = _condicion_fase(fase)
            where.append(
                f"{_GRUPO} IN (SELECT g FROM ("
                f"  SELECT {_GRUPO} AS g, l.estado AS estado,"
                f"         ROW_NUMBER() OVER (PARTITION BY {_GRUPO}"
                f"                             ORDER BY l.estado = '{ESTADO_PREVIO}',"
                "                                      l.fecha_publicacion DESC, l.id DESC) AS rn"
                f"  {entrada}) WHERE rn = 1 AND {cond})")
            params.extend(p_entrada + p_fase)

    _condiciones_mas_filtros(
        con, where, params, organo=organo, empresa=empresa, cpv=cpv,
        procedimiento=procedimiento, publicada_desde=publicada_desde,
        publicada_hasta=publicada_hasta, importe_max=importe_max, sda=sda,
        nivel_admin=nivel_admin, importe=importe)
    return where, params


# --- «Más filtros» de la Bandeja ----------------------------------------------------
#
# Organismo, empresa, CPV, procedimiento, fechas, importe máximo y fuente. Lo que entra en
# la Bandeja es poco —en la base real, 548 anuncios con 255 órganos y 283 empresas—, así
# que los nombres se resuelven en Python sobre los que hay y viajan a SQLite como una
# lista JSON (`json_each`): una sola variable, sin el tope de 999 de los SQLite viejos.

# El nombre de cada fuente en el desplegable. Las que no están aquí salen con su clave.
FUENTES_BANDEJA = {
    "placsp:licitaciones": "Plataforma del Estado",
    "placsp:agregadas": "Plataformas autonómicas",
    "placsp:consultas_previas": "Consultas previas",
    "placsp:menores": "Contratos menores",
    "ted": "TED (Unión Europea)",
    "catalunya": "Cataluña",
}


def _valores_de_la_bandeja(con, columna: str) -> list[str]:
    """Los valores distintos de una columna entre lo que puede salir en la Bandeja."""
    return [f[0] for f in con.execute(
        f"SELECT DISTINCT l.{columna} FROM licitaciones l"
        f" WHERE {_ENTRADA_BANDEJA} AND l.{columna} IS NOT NULL")]


def _organos_que_casan(con, texto: str) -> list[str]:
    """Los órganos cuyo nombre contiene el texto, sin mirar tildes ni mayúsculas: con
    «diputación foral de bizkaia» salen todos sus firmantes."""
    buscado = _normalizar_busqueda(texto)
    return [o for o in _valores_de_la_bandeja(con, "organo")
            if buscado in _normalizar_busqueda(o)]


def _empresas_que_casan(con, texto: str) -> list[str]:
    """Las razones sociales de una empresa: las que contienen el texto, o cuya razón
    social normalizada (`normalizar_empresa`, la de las fichas y el ranking) contiene la
    de lo escrito. «S2 Grupo» trae sus tres variantes."""
    buscado = _normalizar_busqueda(texto)
    clave = normalizar_empresa(texto)
    salida = []
    for nombre in _valores_de_la_bandeja(con, "adjudicatario"):
        if buscado in _normalizar_busqueda(nombre):
            salida.append(nombre)
        elif clave and clave in (normalizar_empresa(nombre) or ""):
            salida.append(nombre)
    return salida


def _procedimientos_crudos(con, nombre: str) -> list[str]:
    """Los valores tal como los publica la fuente que se pintan como `nombre`:
    «Abierto» trae también «Obert»."""
    return [p for p in _valores_de_la_bandeja(con, "procedimiento")
            if _nombre_procedimiento(p) == nombre]


def _en_lista(where: list, params: list, columna: str, valores: list) -> None:
    if not valores:
        # Nada casa con lo escrito: lista vacía, que es la respuesta, y no un error.
        where.append("1=0")
        return
    where.append(f"{columna} IN (SELECT value FROM json_each(?))")
    params.append(json.dumps(valores, ensure_ascii=False))


def _es_dia(valor: str) -> bool:
    try:
        return len(valor) == 10 and date.fromisoformat(valor) is not None
    except ValueError:
        return False


# El importe con el que la Bandeja filtra: el de los lotes que encajan, si de la
# licitación solo encajan algunos lotes, o el de la licitación. Solo donde la consulta
# une `matches` como `m` (la Bandeja y su contador): «Otras» no tiene coincidencias.
_IMPORTE_POR_LOTE = "COALESCE(m.importe_lotes, l.importe_referencia)"

# Valores del filtro de sistemas dinámicos de adquisición. «vigentes»: los SDA que aún
# admiten adhesiones (fin de plazo sin pasar, o sin fecha). No se mira el estado: PLACSP
# marca «adjudicada» un SDA en cuanto admite a los primeros, y sigue abierto a los demás.
SDA_VIGENTES = "vigentes"
SDA_SIN = "sin"


def _condiciones_mas_filtros(con, where: list, params: list, *, organo, empresa, cpv,
                             procedimiento, publicada_desde, publicada_hasta,
                             importe_max, sda=None, nivel_admin=None,
                             importe="l.importe_referencia") -> None:
    """Añade a `where` los de «Más filtros». Todos van por anuncio, como los de siempre,
    salvo las fechas, que van por expediente: «publicada» es la PRIMERA publicación, la de
    la píldora de la tarjeta y la de la Analítica, y la adjudicación de un pliego de 2024
    publicada este año no lo convierte en uno de este año."""
    if organo and organo.strip():
        _en_lista(where, params, "l.organo", _organos_que_casan(con, organo))
    if empresa and empresa.strip():
        _en_lista(where, params, "l.adjudicatario", _empresas_que_casan(con, empresa))
    if cpv:
        if not (cpv.isdigit() and len(cpv) in (2, 8)):
            raise ValueError("el CPV tiene que ser una división (2 cifras) o un código (8)")
        # Con un espacio delante de cada código, para que «72» no case con «172…».
        where.append("(' ' || COALESCE(l.cpv, '')) LIKE ?")
        params.append(f"% {cpv}%")
    if procedimiento:
        _en_lista(where, params, "l.procedimiento", _procedimientos_crudos(con, procedimiento))
    if importe_max is not None:
        where.append(f"{importe} <= ?")
        params.append(float(importe_max))
    # Sistemas dinámicos de adquisición (ver `model.parece_sda`): los SDA vigentes, o
    # todo menos los SDA. La marca es igual en todo el expediente (`db.propagar_sda`), así que
    # filtrar por anuncio no parte ninguna tarjeta.
    if sda == SDA_VIGENTES:
        where.append("l.sda = 1 AND (l.fecha_limite_presentacion IS NULL"
                     " OR substr(l.fecha_limite_presentacion, 1, 10) >= date('now'))")
    elif sda == SDA_SIN:
        where.append("COALESCE(l.sda, 0) = 0")
    elif sda:
        raise ValueError(f"sda tiene que ser '{SDA_VIGENTES}' o '{SDA_SIN}'")
    if nivel_admin:
        where.append("l.nivel_admin = ?")
        params.append(nivel_admin)
    for valor, nombre in ((publicada_desde, "publicada_desde"),
                          (publicada_hasta, "publicada_hasta")):
        if valor and not _es_dia(valor):
            raise ValueError(f"{nombre} tiene que ser 'AAAA-MM-DD'")
    if publicada_desde or publicada_hasta:
        having, p_having = [], []
        if publicada_desde:
            having.append("MIN(substr(l.fecha_publicacion, 1, 10)) >= ?")
            p_having.append(publicada_desde)
        if publicada_hasta:
            having.append("MIN(substr(l.fecha_publicacion, 1, 10)) <= ?")
            p_having.append(publicada_hasta)
        where.append(
            f"{_GRUPO} IN (SELECT {_GRUPO} FROM licitaciones l WHERE {_ENTRADA_BANDEJA}"
            f" GROUP BY {_GRUPO} HAVING {' AND '.join(having)})")
        params.extend(p_having)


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


def opciones_bandeja(con: sqlite3.Connection) -> dict:
    """Lo que ofrecen los desplegables y las sugerencias de «Más filtros», cada cosa con
    cuántos expedientes de la Bandeja tiene (sin lo descartado, que no se ve si no se
    pide).

    En CPV, procedimiento y fuente ese número es exactamente el que da la lista al
    elegirlo. En órganos y empresas solo ordena las sugerencias: el filtro busca el texto
    DENTRO del nombre, así que «Telefónica Soluciones» trae también los lotes que ganó
    junto a otras («A · B · Telefónica…»), y eso es más de lo que se cuenta aquí. Por eso
    se juntan las variantes —mayúsculas en los órganos, razones sociales en las empresas,
    como en el ranking— y la pantalla no pinta el número de esas dos.
    """
    clave = (_firma_de_la_base(con), "opciones-bandeja")
    if clave in _MEMO_FICHAS:
        return _MEMO_FICHAS[clave]

    filas = con.execute(
        f"""SELECT {_GRUPO} AS g, l.organo, l.adjudicatario, l.procedimiento, l.cpv, l.fuente,
                   l.nivel_admin
              FROM licitaciones l LEFT JOIN revisiones r ON r.licitacion_id = l.id
             WHERE {_ENTRADA_BANDEJA} AND COALESCE(r.estado, 'nuevo') != 'descartado'"""
    ).fetchall()

    def agrupar(claves_de):
        """{clave: {"g": expedientes, "nombres": {variante: expedientes}}}."""
        grupos: dict = {}
        for f in filas:
            for clave_, nombre in claves_de(f):
                if not clave_:
                    continue
                d = grupos.setdefault(clave_, {"g": set(), "nombres": {}})
                d["g"].add(f["g"])
                d["nombres"].setdefault(nombre, set()).add(f["g"])
        return grupos

    def lista(grupos, elegir=lambda nombres: max(nombres, key=lambda n: (len(nombres[n]), n))):
        salida = []
        for d in grupos.values():
            nombre = elegir(d["nombres"])
            salida.append({"valor": nombre, "nombre": nombre, "expedientes": len(d["g"])})
        return sorted(salida, key=lambda x: (-x["expedientes"], x["nombre"]))

    normalizadas: dict = {}

    def empresas_de(f):
        for parte in _SEPARADORES_EMPRESAS.split(f["adjudicatario"] or ""):
            parte = parte.strip()
            if parte not in normalizadas:
                normalizadas[parte] = normalizar_empresa(parte) if parte else None
            yield normalizadas[parte], parte

    def codigos(f):
        return set((f["cpv"] or "").split())

    def con_nombre(grupos, nombre):
        return [{"valor": c, "nombre": nombre(c), "expedientes": len(d["g"])}
                for c, d in sorted(grupos.items(), key=lambda x: (-len(x[1]["g"]), x[0]))]

    divisiones = agrupar(lambda f: [(d, d) for d in _divisiones_cpv(codigos(f))])
    del_producto = agrupar(lambda f: [(c, c) for c in _codigos_cpv(codigos(f))
                                      if c in CPV_DEL_PRODUCTO])
    datos = {
        "organos": lista(agrupar(lambda f: [(_normalizar_busqueda(f["organo"]),
                                              (f["organo"] or "").strip())])),
        # La variante más larga, como el ranking: suele ser la razón social completa.
        "empresas": lista(agrupar(empresas_de), elegir=lambda nombres: max(nombres, key=len)),
        "procedimientos": lista(agrupar(lambda f: [(_nombre_procedimiento(f["procedimiento"]),
                                                     _nombre_procedimiento(f["procedimiento"]))])),
        "cpv": con_nombre(divisiones, lambda d: f"{d} · {DIVISIONES_CPV.get(d, 'otros')}")
               + con_nombre(del_producto, lambda c: f"{c} · {CPV_DEL_PRODUCTO[c]}"),
        "fuentes": con_nombre(agrupar(lambda f: [(f["fuente"], f["fuente"])]),
                              lambda v: FUENTES_BANDEJA.get(v, v)),
        "niveles_admin": con_nombre(
            agrupar(lambda f: [(f["nivel_admin"], f["nivel_admin"])]),
            lambda v: v,
        ),
    }
    if len(_MEMO_FICHAS) >= _MEMO_FICHAS_MAXIMO:
        _MEMO_FICHAS.clear()
    _MEMO_FICHAS[clave] = datos
    return datos


# Los tramos de la barra de «Qué tengo de verdad hoy», por el estado del último anuncio
# de cada expediente. `otras` es todo lo demás: anuladas, sin estado conocido o sin estado.
FASES_CARTERA = {
    "abiertas": (ESTADO_PUBLICADA, ESTADO_PREVIO),
    "evaluacion": (ESTADO_EVALUACION,),
    "adjudicadas": (ESTADO_ADJUDICADA, ESTADO_FORMALIZADA, ESTADO_RESUELTA),
    "otras": (),
}


def fase_de(estado: str | None) -> str:
    for clave, estados in FASES_CARTERA.items():
        if estado in estados:
            return clave
    return "otras"


def _condicion_fase(fase: str) -> tuple[str, list]:
    if fase not in FASES_CARTERA:
        raise ValueError(f"fase no válida: {fase}. Válidas: {', '.join(FASES_CARTERA)}")
    if fase != "otras":
        estados = list(FASES_CARTERA[fase])
        return f"estado IN ({', '.join('?' * len(estados))})", estados
    conocidos = [e for v in FASES_CARTERA.values() for e in v]
    return f"COALESCE(estado, '') NOT IN ({', '.join('?' * len(conocidos))})", conocidos


def contar(con: sqlite3.Connection, **filtros) -> int:
    """Cuántos expedientes cumplen esos filtros. La misma unidad que la lista."""
    where, params = _condiciones(con, **filtros)
    return con.execute(
        f"""SELECT COUNT(*) FROM (
                SELECT {_GRUPO} AS g
                  {_DESDE_BANDEJA}
                 WHERE {_VISIBLE} AND {" AND ".join(where)}
                 GROUP BY g
            )""",
        [*ESTADOS_PROTEGIDOS, *params],
    ).fetchone()[0]


def bandeja(
    con: sqlite3.Connection,
    *,
    perfil: str | None = None,
    estado_revision: str | None = None,
    solo_vivas: bool = True,
    cierran_en_dias: int | None = None,
    ccaa: str | None = None,
    fuente: str | None = None,
    importe_min: float | None = None,
    busqueda: str | None = None,
    solo_novedades: bool = False,
    con_plazo: bool = False,
    sin_vencidas: bool = False,
    solo_casan: bool = False,
    puntuacion_min: float | None = None,
    cerradas: bool = False,
    fase: str | None = None,
    organo: str | None = None,
    empresa: str | None = None,
    cpv: str | None = None,
    procedimiento: str | None = None,
    publicada_desde: str | None = None,
    publicada_hasta: str | None = None,
    importe_max: float | None = None,
    sda: str | None = None,
    nivel_admin: str | None = None,
    orden: str = ORDEN_POR_DEFECTO,
    limite: int = 200,
    offset: int = 0,
) -> dict:
    """Licitaciones que han casado con algún perfil, con su estado de triaje.

    Y también lo que sigues o has presentado aunque ya no case: ver
    `ESTADOS_PROTEGIDOS`.
    """
    filtros = dict(
        perfil=perfil, estado_revision=estado_revision, solo_vivas=solo_vivas,
        cierran_en_dias=cierran_en_dias, ccaa=ccaa, fuente=fuente,
        importe_min=importe_min, busqueda=busqueda, solo_novedades=solo_novedades,
        con_plazo=con_plazo, sin_vencidas=sin_vencidas, solo_casan=solo_casan,
        puntuacion_min=puntuacion_min, cerradas=cerradas, fase=fase,
        organo=organo, empresa=empresa, cpv=cpv, procedimiento=procedimiento,
        publicada_desde=publicada_desde, publicada_hasta=publicada_hasta,
        importe_max=importe_max, sda=sda, nivel_admin=nivel_admin, por_lote=True,
    )
    where, params = _condiciones(con, **filtros)
    orden_sql = ORDENES.get(orden, ORDENES[ORDEN_POR_DEFECTO])

    # Dos agrupaciones encadenadas, cada una arreglando un problema distinto:
    #
    # 1. `GROUP BY l.id` — una licitación puede casar con varios perfiles y el JOIN
    #    devolvía una fila por cada uno, así que salía repetida mientras `total`
    #    contaba licitaciones distintas. Eso descuadraba también la paginación,
    #    porque `offset` avanza contando filas.
    # 2. `PARTITION BY clave_grupo` — una misma licitación genera varios anuncios a
    #    lo largo de su vida (licitación, corrección, adjudicación por lotes) y cada
    #    uno es un registro: LANTIK aparecía dos veces y CSIRT Canarias cuatro. Se
    #    queda el anuncio más reciente de cada expediente, con el número de anuncios
    #    del grupo para poder decirlo en la tarjeta. El anuncio previo va el último
    #    aunque sea más reciente: PLACSP fecha la licitación el día de su primer anuncio,
    #    que puede ser anterior al previo de TED, y la tarjeta enseñaría «sin plazo» de un
    #    contrato ya licitado. Mismo orden en el filtro de fase y en sus cifras.
    sql = f"""
        SELECT * FROM (
            SELECT l.*,
                   group_concat(DISTINCT m.perfil) AS perfil,
                   MAX(m.puntuacion) AS puntuacion,
                   group_concat(m.motivo, '  ||  ') AS motivo,
                   MAX(m.lotes) AS lotes_encajan,
                   MAX(m.importe_lotes) AS importe_lotes,
                   COALESCE(MAX(m.importe_lotes), l.importe_referencia) AS importe_orden,
                   COALESCE(r.estado, 'nuevo') AS estado_revision,
                   r.asignado_a, r.notas, r.motivo_descarte,
                   CASE
                     -- Cerrada sin plazo: con lo vencido, no con «sin plazo», y con la
                     -- publicación haciendo de cierre, para que lo adjudicado esta
                     -- semana quede arriba dentro de lo vencido.
                     WHEN l.fecha_limite_presentacion IS NULL
                          AND l.estado IN ({_CERRADOS_SQL})
                       THEN MIN(-1, COALESCE(
                              CAST(julianday(substr(l.fecha_publicacion, 1, 10))
                                   - julianday('now') AS INTEGER), -99999))
                     WHEN l.fecha_limite_presentacion IS NULL THEN 9999
                     ELSE CAST(julianday(substr(l.fecha_limite_presentacion, 1, 10))
                               - julianday('now') AS INTEGER)
                   END AS orden_urgencia,
                   COUNT(*) OVER (PARTITION BY {_GRUPO}) AS anuncios,
                   MIN(l.fecha_publicacion) OVER (PARTITION BY {_GRUPO})
                       AS primera_publicacion,
                   ROW_NUMBER() OVER (
                       PARTITION BY {_GRUPO}
                       ORDER BY l.estado = '{ESTADO_PREVIO}',
                                l.fecha_publicacion DESC, l.id DESC
                   ) AS _rn
              {_DESDE_BANDEJA}
             WHERE {_VISIBLE} AND {" AND ".join(where)}
             GROUP BY l.id
        ) l
         WHERE _rn = 1
         ORDER BY {orden_sql}
         LIMIT ? OFFSET ?
    """
    filas = con.execute(
        sql, [*ESTADOS_PROTEGIDOS, *params, limite, offset]
    ).fetchall()

    total = contar(con, **filtros)

    # Cuántas habría sin los filtros del usuario, para poder decir "57 de 668" y
    # que se entienda por qué no salen todas.
    total_sin_filtros = contar(con, solo_vivas=False)

    items = enlaces.anotar(con, [_preparar_item(dict(f)) for f in filas])
    anotar_llego_cerrada(con, items)
    return {"total": total, "total_sin_filtros": total_sin_filtros, "items": items}


def _lotes_encajan(texto: str | None) -> list[dict]:
    """Los lotes que encajan, tal como los guarda `matching._lotes_que_encajan`."""
    try:
        lotes = json.loads(texto) if texto else []
    except json.JSONDecodeError:
        return []
    return lotes if isinstance(lotes, list) else []


def _preparar_item(d: dict) -> dict:
    """Una fila de la bandeja tal como la pinta la tarjeta. La usan también las fichas."""
    d["cpv"] = (d.get("cpv") or "").split()
    try:
        d["urls_pliegos"] = json.loads(d.get("urls_pliegos") or "[]")
    except json.JSONDecodeError:
        d["urls_pliegos"] = []
    try:
        d["documentos"] = json.loads(d.get("documentos") or "[]")
    except (json.JSONDecodeError, TypeError):
        d["documentos"] = []
    d.pop("raw", None)
    d.pop("texto_busqueda", None)
    d["lotes_encajan"] = _lotes_encajan(d.get("lotes_encajan"))
    d["dias_restantes"] = _dias_restantes(d.get("fecha_limite_presentacion"))
    # «Nueva» se decide aquí y no en la interfaz: la regla vive en un sitio, y así
    # el CSV y la pantalla no pueden discrepar sobre qué es reciente.
    dias = _dias_desde(d.get("primera_publicacion"))
    d["dias_desde_publicacion"] = dias
    d["es_nueva"] = dias is not None and 0 <= dias <= DIAS_NUEVA
    return d


# --- Fichas que llegaron cerradas ---------------------------------------------
#
# Fichas que el radar recibió ya adjudicadas (o resueltas, o formalizadas) y sin fecha
# límite en ningún anuncio de su expediente. Nunca fueron una oportunidad para presentarse
# desde aquí: sirven para saber quién ganó y cuándo vence. Se calcula al consultar, con
# los datos de la ficha, y no se guarda: una ficha nueva así sale marcada sin hacer nada,
# y si después llega el anuncio de licitación con su plazo, la marca se va sola.
#
# El motivo es para explicarlo en la interfaz, y el orden importa: va primero lo que dice
# por qué no hubo plazo público, después lo que dice por qué el radar no lo tiene.
# Medido en la base real (88 expedientes de la Bandeja): 57 de TED, 17 de acuerdo marco,
# 5 negociados sin publicidad y 9 sin motivo más concreto.
PROCEDIMIENTOS_ACUERDO_MARCO = ("Basado en acuerdo marco",
                                "Basado en sistema dinámico de adquisición")
# La Dirección General de Racionalización y Centralización de la Contratación (la Junta
# de Contratación Centralizada) publica sus contratos derivados como «Restringido», no
# como «Basado en acuerdo marco»: el procedimiento solo no los reconoce.
NIFS_CENTRALIZACION = ("E04962703",)
PROCEDIMIENTO_NEGOCIADO_SIN_PUBLICIDAD = "Negociado sin publicidad"


def _motivo_llego_cerrada(f, vista_viva: bool) -> str:
    if (f["procedimiento"] in PROCEDIMIENTOS_ACUERDO_MARCO
            or f["nif_organo"] in NIFS_CENTRALIZACION):
        return "acuerdo_marco"
    if f["procedimiento"] == PROCEDIMIENTO_NEGOCIADO_SIN_PUBLICIDAD:
        return "negociado"
    if (f["fuente"] or "").startswith("ted"):
        return "ted"
    if vista_viva:
        return "vista_viva"
    return "generico"


def anotar_llego_cerrada(con: sqlite3.Connection, items: list[dict]) -> list[dict]:
    """Pone en cada tarjeta `llego_cerrada`: `{"motivo": …}` si llegó cerrada (ver
    arriba), o `None`. Si la lleva, quita «Nueva»: no es una oportunidad nueva.

    Lee de la base lo que necesita, y no de la tarjeta: cada pestaña monta las suyas con
    columnas distintas, y así la regla es la misma en todas.
    """
    for it in items:
        it["llego_cerrada"] = None
    ids = [it["id"] for it in items if it.get("id") is not None]
    if not ids:
        return items

    candidatas: dict[int, sqlite3.Row] = {}
    for tanda in db._por_tandas(ids):
        for f in con.execute(
                f"""SELECT id, estado, procedimiento, fuente, nif_organo, clave_grupo
                      FROM licitaciones
                     WHERE id IN ({", ".join("?" * len(tanda))})
                       AND fecha_limite_presentacion IS NULL
                       AND estado IN ({", ".join("?" * len(ESTADOS_CERRADOS))})""",
                [*tanda, *ESTADOS_CERRADOS]):
            candidatas[f["id"]] = f
    if not candidatas:
        return items

    # Los demás anuncios de cada expediente: si alguno trae plazo, es una licitación
    # normal que ya venció; si alguno se vio vivo, el radar no la recibió cerrada.
    def grupo(f) -> str:
        return f["clave_grupo"] or str(f["id"])

    ids_por_grupo: dict[str, set[int]] = {grupo(f): {f["id"]} for f in candidatas.values()}
    con_plazo: set[str] = set()
    vivas: set[str] = set()
    claves = [f["clave_grupo"] for f in candidatas.values() if f["clave_grupo"]]
    for tanda in db._por_tandas(sorted(set(claves))):
        for f in con.execute(
                f"""SELECT id, clave_grupo, estado,
                           fecha_limite_presentacion IS NOT NULL AS plazo
                      FROM licitaciones
                     WHERE clave_grupo IN ({", ".join("?" * len(tanda))})""", tanda):
            ids_por_grupo[f["clave_grupo"]].add(f["id"])
            if f["plazo"]:
                con_plazo.add(f["clave_grupo"])
            if f["estado"] in ESTADOS_VIVOS:
                vivas.add(f["clave_grupo"])
    grupo_de = {i: g for g, ids_g in ids_por_grupo.items() for i in ids_g}
    vivos = sorted(ESTADOS_VIVOS)
    for tanda in db._por_tandas(sorted(grupo_de)):
        for f in con.execute(
                f"""SELECT DISTINCT licitacion_id FROM licitaciones_versiones
                     WHERE licitacion_id IN ({", ".join("?" * len(tanda))})
                       AND estado IN ({", ".join("?" * len(vivos))})""",
                [*tanda, *vivos]):
            vivas.add(grupo_de[f["licitacion_id"]])

    for it in items:
        f = candidatas.get(it.get("id"))
        if f is None or grupo(f) in con_plazo:
            continue
        it["llego_cerrada"] = {"motivo": _motivo_llego_cerrada(f, grupo(f) in vivas)}
        it["es_nueva"] = False
    return items


# --- Otras licitaciones -------------------------------------------------------

# Lo que la pestaña «Otras licitaciones» deja fuera: todo lo que ya está en la Bandeja.
#
# Por EXPEDIENTE y no por ficha. Un expediente puede tener un anuncio que casa con un
# perfil y otro que no —la corrección, un lote—: medido, 65 fichas sin coincidencia
# viven dentro de 421 expedientes que sí la tienen. Excluyendo por ficha, el mismo
# contrato saldría en las dos pestañas.
#
# Y lo que sigues o has presentado tampoco, aunque no case: también está en la Bandeja
# (ver `ESTADOS_PROTEGIDOS`). Es lo que convierte «Siguiendo» en esta pestaña en «pásalo
# a mi Bandeja», sin un botón aparte.
_FUERA_DE_LA_BANDEJA = (
    f"{_GRUPO} NOT IN (SELECT COALESCE(l2.clave_grupo, CAST(l2.id AS TEXT))"
    "                  FROM matches m2 JOIN licitaciones l2 ON l2.id = m2.licitacion_id)"
    f" AND COALESCE(r.estado, 'nuevo') NOT IN ({_marcas_protegidos})"
)

_DESDE_OTRAS = """FROM licitaciones l
              LEFT JOIN revisiones r ON r.licitacion_id = l.id"""

# El tipo de contrato llega en castellano, en catalán y mezclado («Suministros ·
# Servicios»), así que se filtra por raíces. Un contrato mixto sale en los dos tipos,
# que es justo lo que hay que ver de él.
TIPOS_CONTRATO = {
    "servicios": ("%ervici%", "%ervei%"),
    "suministros": ("%uministr%", "%ubministr%"),
    "obras": ("%obra%", "%obres%"),
}

# La urgencia de `ORDENES` desempata por puntuación, que aquí no existe: queda a NULL
# para todas y el desempate pasa al `l.id` final. «Mejor puntuación» no se ofrece.
ORDENES_OTRAS = {k: v for k, v in ORDENES.items() if k != "puntuacion"}
# «Otras» no pasa por `matches`: ahí no hay lotes que encajen, cuenta la licitación entera.
ORDENES_OTRAS["importe"] = "l.importe_referencia DESC, l.id ASC"


def _condiciones_otras(con, *, categorias_elegidas, tipo, **filtros) -> tuple[list, list]:
    """El WHERE de la pestaña: el de la Bandeja más las temáticas y el tipo."""
    where, params = _condiciones(con, **filtros)
    if categorias_elegidas:
        trozos = []
        it = [c for c in categorias_elegidas if c != categorias.RESTO]
        if it:
            trozos.append("l.id IN (SELECT licitacion_id FROM categorias"
                          f" WHERE categoria IN ({', '.join('?' * len(it))}))")
            params.extend(it)
        if categorias.RESTO in categorias_elegidas:
            # «Lo que no es IT» y no «lo que lleva la etiqueta resto»: son lo mismo, pero
            # la lista de lo IT tiene 84.000 fichas y la del resto 620.000, y SQLite
            # materializa la lista entera antes de mirar la primera fila.
            todas = list(categorias.POR_CLAVE)
            trozos.append("l.id NOT IN (SELECT licitacion_id FROM categorias"
                          f" WHERE categoria IN ({', '.join('?' * len(todas))}))")
            params.extend(todas)
        where.append("(" + " OR ".join(trozos) + ")")
    if tipo in TIPOS_CONTRATO:
        patrones = TIPOS_CONTRATO[tipo]
        where.append("(" + " OR ".join("l.tipo_contrato LIKE ?" for _ in patrones) + ")")
        params.extend(patrones)
    elif tipo == "otros":
        todos = [p for ps in TIPOS_CONTRATO.values() for p in ps]
        where.append("NOT (" + " OR ".join("COALESCE(l.tipo_contrato, '') LIKE ?"
                                           for _ in todos) + ")")
        params.extend(todos)
    return [_FUERA_DE_LA_BANDEJA, *where], [*ESTADOS_PROTEGIDOS, *params]


def otras(
    con: sqlite3.Connection,
    *,
    categorias_elegidas: list[str] | None = None,
    busqueda: str | None = None,
    solo_vivas: bool = True,
    ccaa: str | None = None,
    tipo: str | None = None,
    importe_min: float | None = None,
    estado_revision: str | None = None,
    orden: str = ORDEN_POR_DEFECTO,
    limite: int = 100,
    offset: int = 0,
) -> dict:
    """Lo que el radar descarga y no casa con ningún perfil, ordenado por temáticas.

    Es casi toda la base —695.000 expedientes—, así que la consulta no puede tener la
    forma de `bandeja()`, que arrastra `l.*` por las funciones de ventana: con el
    histórico entero eso ordenaría gigas de `raw` para enseñar cien tarjetas. Aquí se
    hace en dos pasos. El primero decide qué expedientes y en qué orden con las cuatro
    columnas que hacen falta; el segundo trae la ficha completa solo de los cien de la
    página.

    Devuelve además `por_categoria`: cuántos expedientes de cada temática cumplen el
    resto de filtros, para poner la cifra en cada chip.
    """
    categorias_elegidas = [c for c in (categorias_elegidas or [])
                           if c in categorias.POR_CLAVE or c == categorias.RESTO]
    filtros = dict(estado_revision=estado_revision, solo_vivas=solo_vivas, ccaa=ccaa,
                   importe_min=importe_min, busqueda=busqueda)
    where, params = _condiciones_otras(
        con, categorias_elegidas=categorias_elegidas, tipo=tipo, **filtros)
    orden_sql = ORDENES_OTRAS.get(orden, ORDENES_OTRAS[ORDEN_POR_DEFECTO])

    filas = con.execute(
        f"""WITH f AS (
                SELECT l.id, {_GRUPO} AS g, l.fecha_publicacion, l.importe_referencia,
                       l.fecha_limite_presentacion
                  {_DESDE_OTRAS}
                 WHERE {" AND ".join(where)}
            )
            SELECT * FROM (
                SELECT f.id, f.importe_referencia, NULL AS puntuacion,
                       CASE
                         WHEN f.fecha_limite_presentacion IS NULL THEN 9999
                         ELSE CAST(julianday(substr(f.fecha_limite_presentacion, 1, 10))
                                   - julianday('now') AS INTEGER)
                       END AS orden_urgencia,
                       COUNT(*) OVER (PARTITION BY g) AS anuncios,
                       MIN(f.fecha_publicacion) OVER (PARTITION BY g) AS primera_publicacion,
                       ROW_NUMBER() OVER (
                           PARTITION BY g ORDER BY f.fecha_publicacion DESC, f.id DESC
                       ) AS _rn
                  FROM f
            ) l
            WHERE _rn = 1
            ORDER BY {orden_sql}
            LIMIT ? OFFSET ?""",
        [*params, limite, offset],
    ).fetchall()

    total = con.execute(
        f"SELECT COUNT(DISTINCT {_GRUPO}) {_DESDE_OTRAS} WHERE {' AND '.join(where)}",
        params,
    ).fetchone()[0]

    # Las cifras de los chips: los mismos filtros, menos el de temática. Solo cuando el
    # conjunto es manejable —lo abierto, o una búsqueda—: con el histórico entero son
    # 780.000 filas de `categorias` cruzadas una a una con su ficha, ocho segundos para
    # poner números en unos botones. Entonces los chips salen sin cifra.
    por_categoria = None
    if solo_vivas or busqueda:
        where_sin, params_sin = _condiciones_otras(
            con, categorias_elegidas=None, tipo=tipo, **filtros)
        por_categoria = {
            f["categoria"]: f["total"]
            for f in con.execute(
                f"""SELECT c.categoria, COUNT(DISTINCT {_GRUPO}) AS total
                      {_DESDE_OTRAS}
                      JOIN categorias c ON c.licitacion_id = l.id
                     WHERE {" AND ".join(where_sin)}
                     GROUP BY c.categoria""",
                params_sin,
            )
        }

    ids = [f["id"] for f in filas]
    completas = _fichas_completas(con, ids)
    items = []
    for f in filas:
        d = completas[f["id"]]
        d["anuncios"] = f["anuncios"]
        d["primera_publicacion"] = f["primera_publicacion"]
        d["dias_restantes"] = _dias_restantes(d.get("fecha_limite_presentacion"))
        dias = _dias_desde(f["primera_publicacion"])
        d["dias_desde_publicacion"] = dias
        d["es_nueva"] = dias is not None and 0 <= dias <= DIAS_NUEVA
        items.append(d)

    return {
        "total": total,
        "items": anotar_llego_cerrada(con, enlaces.anotar(con, items)),
        "por_categoria": por_categoria,
        "clasificacion_pendiente": not categorias.al_dia(con),
    }


def _fichas_completas(con: sqlite3.Connection, ids: list[int]) -> dict[int, dict]:
    """La ficha de cada id, como la tarjeta de la bandeja la espera, con sus temáticas."""
    if not ids:
        return {}
    marcas = ", ".join("?" * len(ids))
    salida: dict[int, dict] = {}
    for f in con.execute(
        f"""SELECT l.*, COALESCE(r.estado, 'nuevo') AS estado_revision,
                   r.asignado_a, r.notas, r.motivo_descarte
              FROM licitaciones l LEFT JOIN revisiones r ON r.licitacion_id = l.id
             WHERE l.id IN ({marcas})""",
        ids,
    ):
        d = dict(f)
        d["cpv"] = (d.get("cpv") or "").split()
        try:
            d["urls_pliegos"] = json.loads(d.get("urls_pliegos") or "[]")
        except json.JSONDecodeError:
            d["urls_pliegos"] = []
        for columna in ("raw", "texto_busqueda", "texto_norm", "texto_reglas_norm"):
            d.pop(columna, None)
        d["perfil"] = None
        d["categorias"] = []
        salida[d["id"]] = d
    for f in con.execute(
        f"SELECT licitacion_id, categoria FROM categorias WHERE licitacion_id IN ({marcas})",
        ids,
    ):
        salida[f["licitacion_id"]]["categorias"].append(f["categoria"])
    orden = {c: i for i, c in enumerate([*categorias.POR_CLAVE, categorias.RESTO])}
    for d in salida.values():
        d["categorias"].sort(key=lambda c: orden.get(c, 99))
    return salida


def categorias_de(con: sqlite3.Connection, licitacion_id: int) -> list[str]:
    """Las temáticas de una ficha, en el orden en que se enseñan los chips."""
    orden = {c: i for i, c in enumerate([*categorias.POR_CLAVE, categorias.RESTO])}
    return sorted(
        (f[0] for f in con.execute(
            "SELECT categoria FROM categorias WHERE licitacion_id = ?", (licitacion_id,))),
        key=lambda c: orden.get(c, 99),
    )


def resumen(con: sqlite3.Connection, *, en_marcha: bool = False,
            perfiles_activos: list[str] | None = None) -> dict:
    """Cifras de cabecera y salud de las fuentes.

    Cada cifra se calcula con `contar()`, que es la misma función que usa la lista.
    Antes cada contador tenía su propia consulta y acabaron midiendo cosas
    distintas: la cabecera decía 945 «sin revisar» y al pulsar el filtro salían 57,
    porque la lista agrupa los anuncios de un expediente y los contadores no.

    No se publica el recuento de lo descargado que no cumple los criterios: es un
    número que no se puede consultar en ninguna vista y solo despista.

    `en_marcha` dice si hay una ingesta corriendo ahora mismo. Lo sabe quien llama —el
    servidor tiene el cerrojo a mano— y sirve para no confundir una fila de registro
    todavía abierta con una fuente rota.

    `perfiles_activos` son los nombres de los perfiles marcados como activos en
    `perfiles.json`. También los pasa quien llama, por la misma razón: este módulo lee
    la base y nada más, y así se puede probar sin fichero de configuración delante.
    """
    # También por expedientes agrupados: si aquí se contaran anuncios, el desglose
    # sumaría 921 mientras el total de arriba dice 640, que es justo la incoherencia
    # que había que quitar.
    nombres = [
        f["perfil"] for f in con.execute("SELECT DISTINCT perfil FROM matches ORDER BY perfil")
    ]
    # Y los activos que todavía no han casado con nada, con su cero por delante. Salen
    # porque el desplegable de la bandeja se llena con esta lista, y un perfil que
    # acabas de activar y no aparece se lee como que la aplicación no te ha hecho caso.
    # Enseñarlo con «(0)» dice la verdad: el filtro está puesto y de momento no ha
    # entrado nada por él.
    for nombre in sorted(perfiles_activos or []):
        if nombre not in nombres:
            nombres.append(nombre)
    perfiles = sorted(
        (
            {
                "perfil": nombre,
                "total": contar(con, solo_vivas=False, perfil=nombre),
                "nuevos": contar(
                    con, solo_vivas=False, perfil=nombre, estado_revision="nuevo"
                ),
            }
            for nombre in nombres
        ),
        key=lambda p: (-p["total"], p["perfil"]),
    )

    por_plazo = sin_revisar_por_plazo(con)
    return {
        # «Coincidencias» es una sola cifra en toda la aplicación: todo lo que ha casado
        # (y lo que sigues), el denominador de «15 de 412 coincidencias» de la lista y lo
        # que sale al pulsar «ver todas». La tarjeta de la cabecera que deja fuera lo de
        # plazo vencido se llamaba también así, con otra cifra (108 contra 412), y es
        # `sin_vencer`.
        "coincidencias": contar(con, solo_vivas=False),
        "sin_vencer": contar(con, solo_vivas=False, sin_vencidas=True),
        "en_plazo": contar(con, solo_vivas=True),
        "cierran_7_dias": contar(con, solo_vivas=True, cierran_en_dias=7),
        "sin_revisar": contar(con, solo_vivas=False, estado_revision="nuevo"),
        # El reparto de las sin revisar que ofrece «Limpiar sin revisar…».
        "sin_revisar_vencidas": por_plazo["vencidas"],
        "sin_revisar_sin_fecha": por_plazo["sin_fecha"],
        "siguiendo": contar(con, solo_vivas=False, estado_revision="siguiendo"),
        "presentadas": contar(con, solo_vivas=False, estado_revision="presentada"),
        # El número de la entrada «Siguiendo» de la barra lateral: lo que sigues o has
        # presentado y todavía está en plazo.
        "siguiendo_en_plazo": _siguiendo_en_plazo(con),
        "novedades": _novedades(con),
        # El número del icono de la aplicación en el Dock: lo nuevo desde la última
        # visita, más las consultas previas que sigues cuyo pliego ha salido desde
        # entonces. Sin visita apuntada no hay «desde», y no se cuenta nada.
        "insignia": _novedades(con) + enlaces.licitadas_desde(
            con, _marca_visita(con), ESTADOS_PROTEGIDOS),
        "ultima_visita": _ultima_visita(con),
        "ultima_busqueda": _ultima_busqueda(con),
        "por_perfil": perfiles,
        "ccaa": [
            dict(f)
            for f in con.execute(
                """SELECT l.ccaa, COUNT(DISTINCT l.id) AS total
                     FROM licitaciones l JOIN matches m ON m.licitacion_id = l.id
                    WHERE l.ccaa IS NOT NULL
                    GROUP BY l.ccaa ORDER BY total DESC"""
            )
        ],
        "fuentes": salud(con, en_marcha),
        "cobertura": cobertura(con),
    }


# --- Limpiar lo sin revisar ----------------------------------------------------
#
# Con una base real se acumulan cientos de expedientes «sin revisar» que nadie va a
# mirar uno a uno: 410, de los que 311 tenían el plazo vencido, 96 no publicaban fecha y
# solo 3 estaban en plazo. «Limpiar sin revisar…» los pasa a «vista» de una vez.

CRITERIOS_LIMPIEZA = ("vencidas", "sin_fecha", "todas")


def _sin_revisar_por_expediente(con) -> list[dict]:
    """Cada expediente sin revisar de la Bandeja, con su plazo: `vencidas`, `sin_fecha` o
    `en_plazo`.

    Se decide por EXPEDIENTE y con la fecha límite mayor de TODOS sus anuncios, casen o
    no con un perfil: una corrección que amplía el plazo manda sobre el anuncio original
    aunque su texto ya no case. Es la misma unidad que el contador «sin revisar», así que
    el reparto suma lo que dice el contador.

    Un expediente sin fecha límite que ya está cerrado (ver ESTADOS_CERRADOS) y no tiene
    ningún anuncio vivo cuenta como `vencidas`, no como `sin_fecha`: el momento de
    presentarse, si lo hubo, ya pasó.
    """
    vivos = ", ".join(f"'{e}'" for e in sorted(ESTADOS_VIVOS))
    filas = con.execute(
        f"""SELECT clave, id,
                   CASE WHEN limite IS NULL AND cerrada AND NOT viva THEN 'vencidas'
                        WHEN limite IS NULL THEN 'sin_fecha'
                        WHEN limite < date('now') THEN 'vencidas'
                        ELSE 'en_plazo' END AS plazo
              FROM (
                   SELECT e.clave, e.id,
                          COALESCE(
                              (SELECT MAX(substr(l2.fecha_limite_presentacion, 1, 10))
                                 FROM licitaciones l2 WHERE l2.clave_grupo = e.clave),
                              e.limite) AS limite,
                          COALESCE(
                              (SELECT MAX(l2.estado IN ({vivos}))
                                 FROM licitaciones l2 WHERE l2.clave_grupo = e.clave),
                              e.viva) AS viva,
                          COALESCE(
                              (SELECT MAX(l2.estado IN ({_CERRADOS_SQL}))
                                 FROM licitaciones l2 WHERE l2.clave_grupo = e.clave),
                              e.cerrada) AS cerrada
                     FROM (
                          SELECT {_GRUPO} AS g, MAX(l.clave_grupo) AS clave, MIN(l.id) AS id,
                                 MAX(substr(l.fecha_limite_presentacion, 1, 10)) AS limite,
                                 MAX(l.estado IN ({vivos})) AS viva,
                                 MAX(l.estado IN ({_CERRADOS_SQL})) AS cerrada
                            {_DESDE_BANDEJA}
                           WHERE {_VISIBLE} AND COALESCE(r.estado, 'nuevo') = 'nuevo'
                           GROUP BY g
                     ) e
              )""",
        list(ESTADOS_PROTEGIDOS),
    ).fetchall()
    return [dict(f) for f in filas]


def sin_revisar_por_plazo(con) -> dict:
    cuenta = {"vencidas": 0, "sin_fecha": 0, "en_plazo": 0}
    for f in _sin_revisar_por_expediente(con):
        cuenta[f["plazo"]] += 1
    return cuenta


def limpiar_sin_revisar(con, criterio: str) -> dict:
    """Pasa a «vista» los expedientes sin revisar que cumplan `criterio`.

    `vencidas` son las de plazo vencido (y las cerradas sin plazo, ver
    `_sin_revisar_por_expediente`), `sin_fecha` las que no publican fecha límite y
    `todas`, todas las sin revisar. Se escribe en todos los anuncios de cada expediente,
    como cualquier triaje (ver `db.ids_del_grupo`), y solo en los que siguen en «nuevo»:
    lo que sigues o has presentado no se toca. Devuelve los ids, que son lo que necesita
    `db.desmarcar_vistas` para deshacerlo.
    """
    if criterio not in CRITERIOS_LIMPIEZA:
        raise ValueError(
            f"criterio no válido: {criterio}. Válidos: {', '.join(CRITERIOS_LIMPIEZA)}"
        )
    elegidos = [f for f in _sin_revisar_por_expediente(con)
                if criterio == "todas" or f["plazo"] == criterio]
    # Por `clave_grupo` cuando la hay, que usa su índice; los anuncios sin grupo son
    # expedientes de un solo anuncio. Pasar por el COALESCE de `_GRUPO` recorrería la
    # base entera.
    claves = [f["clave"] for f in elegidos if f["clave"]]
    ids = [f["id"] for f in elegidos if not f["clave"]]
    for tanda in db._por_tandas(claves):
        marcas = ", ".join("?" * len(tanda))
        ids += [r[0] for r in con.execute(
            f"SELECT id FROM licitaciones WHERE clave_grupo IN ({marcas})", tanda)]
    cambiados = db.marcar_vistas(con, ids)
    return {"expedientes": len(elegidos), "ids": cambiados}


# --- Siguiendo -------------------------------------------------------------------
#
# Lo que sigues o has presentado, en su propia vista y en tres grupos: lo que todavía está
# en plazo, lo que ya no —de eso interesa sobre todo quién se lo llevó— y los contratos
# que sigues desde Vencimientos para llegar antes de la renovación, que van aparte porque
# no son pliegos con plazo sino contratos en curso.


def _clave_expediente(it: dict) -> str:
    return it.get("clave_grupo") or str(it["id"])


def _siguiendo_en_plazo(con) -> int:
    """Cuántos de «Siguiendo» siguen en plazo: su grupo «En plazo» más los contratos que
    sigues desde Vencimientos y aún no han vencido (o no se sabe cuándo vencen)."""
    return (sum(contar(con, solo_vivas=True, estado_revision=e) for e in ESTADOS_PROTEGIDOS)
            + _vencimientos_seguidos_vigentes(con))


def _vencimientos_seguidos_vigentes(con) -> int:
    """Los expedientes en «siguiendo» de Vencimientos que no han vencido todavía (o de
    los que no se sabe cuándo vencen). Con la misma lista que su grupo, para que el
    número y el grupo no puedan discrepar; sin nada seguido no se calcula nada."""
    if not con.execute("SELECT 1 FROM prospeccion WHERE estado = 'siguiendo' LIMIT 1").fetchone():
        return 0
    hoy = con.execute("SELECT date('now')").fetchone()[0]
    return sum(1 for e in _expedientes_prospeccion(con, None)
               if e["prospeccion"]["estado"] == "siguiendo"
               and (not e["fecha_fin"] or e["fecha_fin"][:10] >= hoy))


def vencimientos_seguidos(con) -> list[dict]:
    """Los expedientes que sigues desde Vencimientos, con su fecha de fin y su nota.

    Primero los que tienen fecha, del que vence antes al que vence después (los ya
    vencidos, arriba: son los más urgentes); al final, los que no tienen fecha.
    """
    expedientes = _expedientes_prospeccion(con, None)
    _marcar_renovaciones(expedientes)
    hoy = date.fromisoformat(con.execute("SELECT date('now')").fetchone()[0])
    seguidos = [e for e in expedientes if e["prospeccion"]["estado"] == "siguiendo"]
    for e in seguidos:
        e["dias_para_vencer"] = ((date.fromisoformat(e["fecha_fin"][:10]) - hoy).days
                                 if e["fecha_fin"] else None)
    seguidos.sort(key=lambda e: (e["fecha_fin"] is None, e["fecha_fin"] or "", e["id"]))
    return seguidos


def _adjudicacion(con, it: dict) -> dict | None:
    """Quién ganó el expediente, mirando todos sus anuncios y no solo el que se enseña.

    La tarjeta enseña el anuncio más reciente, y no siempre es el que trae el ganador: una
    corrección o un anuncio de formalización sin adjudicatario puede llegar después.
    """
    if it.get("clave_grupo"):
        donde, valor = "clave_grupo = ?", it["clave_grupo"]
    else:
        donde, valor = "id = ?", it["id"]
    fila = con.execute(
        f"""SELECT adjudicatario, importe_adjudicacion, fecha_adjudicacion
              FROM licitaciones
             WHERE {donde} AND adjudicatario IS NOT NULL
             ORDER BY fecha_adjudicacion IS NULL, fecha_adjudicacion DESC,
                      fecha_publicacion DESC, id DESC
             LIMIT 1""",
        (valor,),
    ).fetchone()
    return dict(fila) if fila else None


def siguiendo(con) -> dict:
    """Lo que sigues y lo presentado, en «en plazo» y «plazo vencido o cerradas».

    «En plazo» es la misma regla que el contador «abiertas» (estado vivo y plazo sin
    vencer, o sin fecha y de los últimos DIAS_ABIERTA_SIN_PLAZO), ordenado por lo que
    cierra antes. El resto, de la fecha límite más reciente a la más antigua, con el
    adjudicatario cuando se conoce.
    """
    en_plazo: list[dict] = []
    todas: list[dict] = []
    for estado in ESTADOS_PROTEGIDOS:
        en_plazo += bandeja(con, estado_revision=estado, solo_vivas=True, limite=1000)["items"]
        todas += bandeja(con, estado_revision=estado, solo_vivas=False, limite=1000)["items"]
    contratos = vencimientos_seguidos(con)
    # Lo que se sigue desde Vencimientos sale solo en su grupo, aunque también se haya
    # seguido su pliego en el triaje: es un contrato en curso, no un plazo vencido.
    de_vencimientos = {e["clave"] for e in contratos}
    vivos = {_clave_expediente(it) for it in en_plazo}
    vencidas = [it for it in todas if _clave_expediente(it) not in vivos
                and _clave_expediente(it) not in de_vencimientos]

    en_plazo.sort(key=lambda it: (it["dias_restantes"] is None, it["dias_restantes"] or 0))
    vencidas.sort(key=lambda it: it.get("fecha_limite_presentacion") or "", reverse=True)
    for it in vencidas:
        ganador = _adjudicacion(con, it)
        if ganador:
            it.update(ganador)
    return {"en_plazo": en_plazo, "vencidas": vencidas, "vencimientos": contratos,
            "total": len(en_plazo) + len(vencidas) + len(contratos)}


def cobertura(con) -> dict:
    """Los agujeros de esta base, en cifras, para que la pantalla no tenga que inventarlas.

    Solo lo que cambia con los datos: cuántos expedientes se quedan sin comunidad —y por
    tanto fuera del reparto territorial y del filtro— y desde cuándo tiene histórico cada
    fuente, que es muy desigual. El resto de las limitaciones son prosa fija y viven en la
    interfaz, porque no dependen de la base.

    Se calcula sobre expedientes y entrando por `matches`, como la Analítica, para que las
    dos pestañas no digan cosas distintas.
    """
    entrada, params = _entrada_expedientes()
    fila = con.execute(
        "SELECT COUNT(*) AS expedientes,"
        "       COUNT(CASE WHEN cc IS NULL THEN 1 END) AS sin_comunidad,"
        "       COUNT(CASE WHEN cc IS NULL AND fu LIKE '%ted%' THEN 1 END) AS sin_comunidad_ted"
        "  FROM ("
        f"   SELECT {_GRUPO} AS g, MAX(l.ccaa) AS cc,"
        "          GROUP_CONCAT(DISTINCT l.fuente) AS fu"
        f"  {entrada} GROUP BY g)", params
    ).fetchone()
    fuentes = [
        {"fuente": f["fuente"], "desde": f["desde"], "hasta": f["hasta"]}
        for f in con.execute(
            "SELECT l.fuente,"
            "       MIN(substr(l.fecha_publicacion, 1, 7)) AS desde,"
            "       MAX(substr(l.fecha_publicacion, 1, 7)) AS hasta"
            f"{entrada} AND l.fecha_publicacion IS NOT NULL"
            " GROUP BY l.fuente ORDER BY l.fuente", params)
    ]
    datos = {k: fila[k] for k in fila.keys()}
    datos["fuentes"] = fuentes
    return datos


def _ultima_busqueda(con) -> str | None:
    """Cuándo terminó la última ingesta que fue bien, para poder mostrarla."""
    fila = con.execute(
        """SELECT MAX(terminado_en) AS cuando FROM ingest_log
            WHERE ok = 1 AND terminado_en IS NOT NULL"""
    ).fetchone()
    return fila["cuando"] if fila else None


def _preferencia(con, clave: str) -> str | None:
    fila = con.execute("SELECT valor FROM preferencias WHERE clave = ?", (clave,)).fetchone()
    return fila["valor"] if fila else None


def _ultima_visita(con) -> str | None:
    return _preferencia(con, "ultima_visita")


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


def _novedades(con) -> int:
    """Coincidencias que han entrado después de la última visita."""
    marca = _marca_visita(con)
    if marca is None:
        return 0
    return con.execute(
        """SELECT COUNT(DISTINCT l.id)
             FROM licitaciones l
             JOIN matches m ON m.licitacion_id = l.id
             LEFT JOIN revisiones r ON r.licitacion_id = l.id
            WHERE l.id > ?
              AND COALESCE(r.estado, 'nuevo') != 'descartado'""",
        (marca,),
    ).fetchone()[0]


# --- Resumen de lo nuevo --------------------------------------------------------
#
# Lo que enseña la pantalla de arranque al terminar la búsqueda y la pestaña «Resumen»:
# cuántos expedientes nuevos hay, por perfil y por temática. Dos clases de periodo, y la
# diferencia importa:
#
# - `busqueda` y `visita` cuentan lo que ha ENTRADO en el radar, por id (los ids son
#   monotónicos, ver `_marca_visita`). Es la pregunta «¿qué hay que no haya visto?».
# - `semana`, `mes` y `trimestre` cuentan lo PUBLICADO en ese plazo, por la primera
#   publicación del expediente, que es la misma fecha con la que ordena la bandeja. Si
#   contaran por entrada, tras la carga inicial «el último trimestre» sería el histórico
#   entero de tres años.
#
# La unidad es el expediente, como en la bandeja: un expediente es nuevo si su PRIMER
# anuncio cae dentro del periodo. El anuncio de TED que se suma a un expediente de PLACSP
# que ya tenías no es una licitación nueva.

PERIODOS_RESUMEN = {
    "busqueda": "la última búsqueda",
    "visita": "desde la última vez",
    "semana": "publicadas en la última semana",
    "mes": "publicadas en el último mes",
    "trimestre": "publicadas en el último trimestre",
}
DIAS_PERIODO = {"semana": 7, "mes": 30, "trimestre": 90}

# Cuántos expedientes se listan como mucho. El resumen es para ver de un vistazo; para
# recorrerlos todos está la bandeja.
ITEMS_RESUMEN = 50

_TEMATICAS_IT = tuple(c.clave for c in categorias.CATEGORIAS)


def ultima_busqueda_terminada(con) -> dict | None:
    fila = con.execute(
        "SELECT * FROM busquedas WHERE terminada IS NOT NULL ORDER BY id DESC LIMIT 1"
    ).fetchone()
    return dict(fila) if fila else None


def _fallos_de_busqueda(con, busqueda: dict) -> list[dict]:
    """Las fuentes que fallaron (o se cortaron) en esa búsqueda, para poder decirlo."""
    filas = con.execute(
        """SELECT fuente, error FROM ingest_log
            WHERE iniciado_en >= ? AND iniciado_en <= ? AND ok = 0
            ORDER BY id""",
        (busqueda["iniciada"], busqueda["terminada"]),
    ).fetchall()
    return [{"fuente": f["fuente"], "nombre": nombre_fuente(f["fuente"]),
             "error": (f["error"] or "")[:300]} for f in filas]


def _ventana(con, periodo: str) -> dict:
    """Traduce el periodo a condiciones: un tramo de ids o una fecha de corte."""
    if periodo == "busqueda":
        b = ultima_busqueda_terminada(con)
        if b is None:
            return {"vacia": True}
        return {"desde_id": b["id_desde"], "hasta_id": b["id_hasta"], "busqueda": b}
    if periodo == "visita":
        from .db import APERTURA_PREVIA, APERTURA_PREVIA_EN

        valor = _preferencia(con, APERTURA_PREVIA)
        try:
            marca = int(valor) if valor is not None else None
        except ValueError:
            marca = None
        cuando = _preferencia(con, APERTURA_PREVIA_EN)
        if marca is None:
            # Antes de esta versión no se apuntaban las aperturas. Lo más parecido que
            # hay es la marca del contador «N nuevas», que es «lo que ya has visto».
            marca, cuando = _marca_visita(con), _ultima_visita(con)
        if marca is None:
            return {"vacia": True}
        return {"desde_id": marca, "hasta_id": None, "cuando": cuando}
    corte = con.execute("SELECT date('now', ?)", (f"-{DIAS_PERIODO[periodo]} day",)).fetchone()[0]
    return {"corte": corte}


def _filtro_ventana(v: dict, alias: str) -> tuple[str, list]:
    """WHERE de la ventana sobre la tabla `alias`, con el «primer anuncio» incluido.

    El NOT EXISTS es lo que hace que cuente el expediente y no el anuncio: si hay un
    anuncio del mismo grupo anterior al periodo, el expediente ya existía.
    """
    if "corte" in v:
        return (
            f"{alias}.fecha_publicacion >= ?"
            f" AND ({alias}.clave_grupo IS NULL OR NOT EXISTS ("
            f"   SELECT 1 FROM licitaciones o WHERE o.clave_grupo = {alias}.clave_grupo"
            f"     AND o.fecha_publicacion < ?))",
            [v["corte"], v["corte"]],
        )
    sql = f"{alias}.id > ?"
    params: list = [v["desde_id"]]
    if v.get("hasta_id") is not None:
        sql += f" AND {alias}.id <= ?"
        params.append(v["hasta_id"])
    sql += (f" AND ({alias}.clave_grupo IS NULL OR NOT EXISTS ("
            f"   SELECT 1 FROM licitaciones o WHERE o.clave_grupo = {alias}.clave_grupo"
            f"     AND o.id <= ?))")
    params.append(v["desde_id"])
    return sql, params


def _total_un_anio_antes(con, periodo: str) -> dict:
    """Cuántos expedientes nuevos hubo en el mismo periodo, un año antes.

    Con la misma regla que el total —el expediente cuenta en la ventana en la que sale su
    primer anuncio— y la misma entrada por `matches`. Sirve para leer «12 esta semana» con
    algo al lado: si hace un año fueron 4, es que algo pasa.
    """
    desde, hasta = con.execute(
        "SELECT date('now', ?, '-1 year'), date('now', '-1 year', '+1 day')",
        (f"-{DIAS_PERIODO[periodo]} day",)).fetchone()
    total = con.execute(
        f"""SELECT COUNT(DISTINCT {_GRUPO})
              FROM matches m
              JOIN licitaciones l ON l.id = m.licitacion_id
              LEFT JOIN revisiones r ON r.licitacion_id = l.id
             WHERE COALESCE(r.estado, 'nuevo') != 'descartado'
               AND l.fecha_publicacion >= ? AND l.fecha_publicacion < ?
               AND (l.clave_grupo IS NULL OR NOT EXISTS (
                    SELECT 1 FROM licitaciones o WHERE o.clave_grupo = l.clave_grupo
                       AND o.fecha_publicacion < ?))""",
        (desde, hasta, desde)).fetchone()[0]
    return {"total": total, "desde": desde, "hasta": hasta}


def resumen_novedades(con: sqlite3.Connection, periodo: str = "busqueda", *,
                      perfiles_activos: list[str] | None = None) -> dict:
    """Expedientes nuevos del periodo, por perfil y por temática, y los primeros de ellos.

    `perfiles_activos` lo pasa quien llama, como en `resumen()`: un perfil activo sin
    nada nuevo tiene que salir con su cero, porque «0 de concienciación» también es una
    respuesta.
    """
    if periodo not in PERIODOS_RESUMEN:
        raise ValueError(
            f"periodo no válido: {periodo}. Válidos: {', '.join(PERIODOS_RESUMEN)}"
        )
    return _resumen_de_ventana(con, _ventana(con, periodo), periodo,
                               perfiles_activos=perfiles_activos)


def novedades_entre(con: sqlite3.Connection, desde_id: int, hasta_id: int, *,
                    perfiles_activos: list[str] | None = None) -> dict:
    """Lo mismo que `resumen_novedades`, para un tramo de ids cualquiera.

    Es lo que cuentan los avisos de macOS (`automatica.avisos_pendientes`), que juntan
    las búsquedas terminadas desde el último aviso: con la ventana cerrada puede haber
    corrido más de una.
    """
    return _resumen_de_ventana(con, {"desde_id": desde_id, "hasta_id": hasta_id}, None,
                               perfiles_activos=perfiles_activos)


def _resumen_de_ventana(con: sqlite3.Connection, v: dict, periodo: str | None, *,
                        perfiles_activos: list[str] | None = None) -> dict:
    salida: dict = {
        "periodo": periodo,
        "etiqueta": PERIODOS_RESUMEN.get(periodo or ""),
        "total": 0,
        "por_perfil": [],
        "por_tematica": [],
        "items": [],
        "busqueda": None,
        "desde": v.get("cuando") or v.get("corte"),
        "sin_datos": bool(v.get("vacia")),
    }
    activos = sorted(perfiles_activos or [])
    if v.get("vacia"):
        salida["por_perfil"] = [{"perfil": n, "total": 0} for n in activos]
        salida["por_tematica"] = [{"clave": c.clave, "nombre": c.nombre, "total": 0}
                                  for c in categorias.CATEGORIAS]
        return salida

    if "busqueda" in v:
        b = v["busqueda"]
        salida["busqueda"] = {
            "iniciada": b["iniciada"], "terminada": b["terminada"],
            "motivo": b["motivo"], "primera_carga": bool(b["primera_carga"]),
            "fallos": _fallos_de_busqueda(con, b),
        }
        salida["desde"] = b["terminada"]

    # Lo que entra en la bandeja: por `matches`, que es la tabla pequeña. Se agrupa aquí
    # y no en SQL porque hacen falta tres cosas del mismo grupo —sus perfiles, su
    # primera fecha y su último anuncio— y son unos pocos miles de filas como mucho.
    filtro, params = _filtro_ventana(v, "l")
    filas = con.execute(
        f"""SELECT {_GRUPO} AS g, l.id, l.fecha_publicacion, m.perfil
              FROM matches m
              JOIN licitaciones l ON l.id = m.licitacion_id
              LEFT JOIN revisiones r ON r.licitacion_id = l.id
             WHERE COALESCE(r.estado, 'nuevo') != 'descartado' AND {filtro}""",
        params,
    ).fetchall()
    grupos: dict[str, dict] = {}
    for f in filas:
        gr = grupos.setdefault(f["g"], {"ids": set(), "perfiles": set(), "fecha": None})
        gr["ids"].add(f["id"])
        gr["perfiles"].add(f["perfil"])
        if f["fecha_publicacion"] and (gr["fecha"] is None or f["fecha_publicacion"] < gr["fecha"]):
            gr["fecha"] = f["fecha_publicacion"]

    conteo: dict[str, int] = {n: 0 for n in activos}
    for gr in grupos.values():
        for perfil in gr["perfiles"]:
            conteo[perfil] = conteo.get(perfil, 0) + 1
    salida["total"] = len(grupos)
    if "corte" in v:
        salida["anterior"] = _total_un_anio_antes(con, periodo)
    salida["por_perfil"] = sorted(
        ({"perfil": n, "total": t} for n, t in conteo.items()),
        key=lambda p: (-p["total"], p["perfil"]),
    )

    # Las temáticas, casen o no con los perfiles: es lo que se ve en «Otras
    # licitaciones». Sin `resto`, que son cientos de miles de obras y suministros.
    #
    # El CROSS JOIN es una orden para SQLite, no un producto cartesiano: obliga a entrar
    # por `licitaciones` —por el índice de fecha o por el tramo de ids— y desde ahí mirar
    # su temática. Al revés, recorría todas las fichas IT de la base para quedarse con las
    # de la última semana: medido sobre la base real, 2,3 s frente a 0,02 s.
    filtro_t, params_t = _filtro_ventana(v, "l")
    marcas = ", ".join("?" * len(_TEMATICAS_IT))
    por_tema = {
        f["categoria"]: f["total"]
        for f in con.execute(
            f"""SELECT c.categoria, COUNT(DISTINCT {_GRUPO}) AS total
                  FROM licitaciones l
                  CROSS JOIN categorias c ON c.licitacion_id = l.id
                  LEFT JOIN revisiones r ON r.licitacion_id = l.id
                 WHERE c.categoria IN ({marcas})
                   AND COALESCE(r.estado, 'nuevo') != 'descartado' AND {filtro_t}
                 GROUP BY c.categoria""",
            [*_TEMATICAS_IT, *params_t],
        )
    }
    salida["por_tematica"] = [
        {"clave": c.clave, "nombre": c.nombre, "total": por_tema.get(c.clave, 0)}
        for c in categorias.CATEGORIAS
    ]

    # Los primeros, por fecha de su primera publicación, con el último anuncio de cada
    # uno: es el que dice cómo está ahora.
    elegidos = sorted(
        grupos.values(), key=lambda gr: (gr["fecha"] or "", max(gr["ids"])), reverse=True
    )[:ITEMS_RESUMEN]
    if elegidos:
        ids = [max(gr["ids"]) for gr in elegidos]
        # Los mismos campos que una fila de la bandeja, para que la pantalla los pinte
        # con la misma tarjeta y se lean igual en los dos sitios.
        detalles = {
            f["id"]: dict(f)
            for f in con.execute(
                f"""SELECT l.id, l.objeto, l.organo, l.importe_referencia,
                           l.fecha_limite_presentacion, l.fecha_publicacion, l.ccaa,
                           l.fuente, l.estado, l.procedimiento, l.adjudicatario,
                           COALESCE(r.estado, 'nuevo') AS estado_revision
                      FROM licitaciones l
                      LEFT JOIN revisiones r ON r.licitacion_id = l.id
                     WHERE l.id IN ({", ".join("?" * len(ids))})""",
                ids,
            )
        }
        for gr, lic_id in zip(elegidos, ids):
            d = detalles.get(lic_id)
            if d is None:
                continue
            d["primera_publicacion"] = gr["fecha"]
            d["perfil"] = ",".join(sorted(gr["perfiles"]))
            d["dias_restantes"] = _dias_restantes(d.get("fecha_limite_presentacion"))
            dias = _dias_desde(gr["fecha"])
            d["dias_desde_publicacion"] = dias
            d["es_nueva"] = dias is not None and 0 <= dias <= DIAS_NUEVA
            salida["items"].append(d)
        anotar_llego_cerrada(con, salida["items"])
    return salida


# Cómo se llama cada fuente en pantalla. El nombre técnico («placsp:agregadas») es el que
# hay que poder buscar en el log; éste es el que lee quien abre la aplicación.
NOMBRE_FUENTE = {
    "placsp:licitaciones": "PLACSP",
    "placsp:agregadas": "PLACSP (comunidades autónomas)",
    "placsp:consultas_previas": "PLACSP (consultas preliminares)",
    "ted": "TED (Unión Europea)",
    "catalunya": "Cataluña",
}


def nombre_fuente(fuente: str) -> str:
    return NOMBRE_FUENTE.get(fuente, fuente)


# Del error crudo de una ingesta a lo que le ha pasado, dicho para quien no lo programó.
# El orden importa: lo más concreto primero, y el «no se pudo conectar» genérico de
# `ErrorRed` al final, porque todos los fallos de red llevan esa etiqueta delante.
_RE_HTTP = re.compile(r"(?:-> HTTP|HTTP Error) (\d{3})")
_MOTIVOS = (
    (("nodename nor servname", "name or service not known", "getaddrinfo",
      "temporary failure in name resolution", "no address associated",
      "network is unreachable", "no route to host"),
     "no hay conexión a internet o no se encuentra el servidor"),
    (("timed out", "timeout"), "el servidor no respondió a tiempo"),
    (("certificate_verify_failed", "sslerror", "[ssl"),
     "no se pudo verificar la conexión segura con el servidor"),
    (("connection refused", "connection reset", "connection aborted",
      "remotedisconnected", "incompleteread", "broken pipe"),
     "el servidor cortó la conexión"),
    (("jsondecodeerror", "parseerror", "badzipfile", "unicodedecodeerror"),
     "el servidor devolvió datos que no se pueden leer"),
    (("errorred",), "no se pudo conectar con el servidor"),
)


def explicar_fallo(error: str | None) -> str:
    """Por qué falló una ingesta, en media frase.

    El error crudo empieza por la URL pedida, y la de Cataluña mide unos 7.000
    caracteres: la bandeja lo cortaba a los 180 y el motivo, que va al final, no se
    llegaba a ver nunca. Sin `error` es que la fila se quedó abierta: el proceso murió a
    mitad de la descarga.
    """
    if not error:
        return "la búsqueda se interrumpió antes de terminar"
    if error.startswith("atascada"):
        return "la descarga se quedó parada y se cortó"
    m = _RE_HTTP.search(error)
    if m:
        codigo = int(m.group(1))
        if codigo == 429:
            return "el servidor pidió esperar por exceso de peticiones (HTTP 429)"
        if codigo >= 500:
            return f"el servidor de la fuente está dando errores (HTTP {codigo})"
        return f"el servidor rechazó la consulta (HTTP {codigo})"
    bajo = error.lower()
    for patrones, motivo in _MOTIVOS:
        if any(p in bajo for p in patrones):
            return motivo
    return "falló la descarga"


# Cuántos días puede pasar una fuente sin publicar NADA (sin filtrar por nuestros términos)
# antes de que eso sea un problema y no un fin de semana. Medido sobre la base real de
# junio de 2025 a noviembre de 2026: el feed nacional de PLACSP nunca pasó de 2 días sin
# datos; el de comunidades autónomas y las consultas previas llegaron a 7; Socrata carga
# Cataluña una vez al día. Una fuente que no está aquí (TED) no se comprueba.
UMBRAL_DIAS_PARADA = {
    "placsp:licitaciones": 3,
    "placsp:agregadas": 8,
    "placsp:consultas_previas": 10,
    "catalunya": 4,
}

_MESES_CORTOS = ("ene", "feb", "mar", "abr", "may", "jun",
                 "jul", "ago", "sep", "oct", "nov", "dic")


def _instante(texto: str | None) -> datetime | None:
    """Un instante ISO de cualquier fuente, con zona: «…+01:00», «…Z» o sin zona (UTC)."""
    if not texto:
        return None
    from datetime import timezone
    t = texto.strip()
    if t.endswith("Z"):
        t = t[:-1] + "+00:00"
    try:
        valor = datetime.fromisoformat(t)
    except ValueError:
        try:
            valor = datetime.fromisoformat(t[:10])
        except ValueError:
            return None
    return valor if valor.tzinfo else valor.replace(tzinfo=timezone.utc)


def _parada(fuente: str, frescura: str | None, comprobado_en: str | None) -> dict | None:
    """Si la fuente lleva más de su umbral sin publicar nada, cuánto y desde cuándo.

    Se mide contra el momento en que se le preguntó, no contra ahora: si nadie abre la
    aplicación en una semana, la fuente no tiene la culpa.
    """
    umbral = UMBRAL_DIAS_PARADA.get(fuente)
    ultimo, cuando = _instante(frescura), _instante(comprobado_en)
    if umbral is None or ultimo is None or cuando is None:
        return None
    dias = (cuando - ultimo).total_seconds() / 86400
    if dias <= umbral:
        return None
    return {"desde": f"{ultimo.day} {_MESES_CORTOS[ultimo.month - 1]}", "dias": int(dias)}


def salud(con, en_marcha: bool = False) -> list[dict]:
    # La última medida de frescura de cada fuente. Va aparte de la última ingesta porque
    # una carga de histórico no la mide, y no por eso la fuente deja de estar parada.
    frescuras = {
        f["fuente"]: (f["frescura"], f["terminado_en"])
        for f in con.execute(
            """SELECT l.fuente, l.frescura, l.terminado_en
                 FROM ingest_log l
                 JOIN (SELECT fuente, MAX(id) AS ult FROM ingest_log
                        WHERE frescura IS NOT NULL GROUP BY fuente) u
                   ON u.ult = l.id""")
    }
    filas = con.execute(
        """SELECT l.fuente, l.iniciado_en, l.terminado_en, l.vistos, l.nuevos,
                  l.actualizados, l.ok, l.error
             FROM ingest_log l
             JOIN (SELECT fuente, MAX(id) AS ult FROM ingest_log GROUP BY fuente) u
               ON u.ult = l.id
            ORDER BY l.fuente"""
    ).fetchall()
    salida = []
    for f in filas:
        d = dict(f)
        d["nombre"] = nombre_fuente(d["fuente"])
        # Solo se avisa de un fallo: no poder conectar, un error del servidor, una
        # descarga cortada. Una ingesta que termina bien sin traer nada NO es un
        # problema: Cataluña y TED filtran por los términos en su servidor y, con un
        # fin de semana y un festivo por medio, es normal que en la ventana que piden
        # no haya nada de ciberseguridad. Avisar de eso pintaba en rojo una fuente sana.
        #
        # Mientras la ingesta corre su fila está abierta (`terminado_en` a NULL y `ok`
        # a 0), y eso es indistinguible de un fallo si solo se mira `ok`. Sin
        # `en_marcha`, una carga inicial en segundo plano salía como fallida durante
        # las dos horas que dura. Hace falta el dato de fuera, no basta con
        # `terminado_en`: una ingesta cortada a lo bruto deja la fila abierta para
        # siempre, y ésa sí es un fallo que hay que contar.
        d["en_curso"] = d["terminado_en"] is None and en_marcha
        d["aviso"] = None
        d["problema"] = None
        # Con qué se recuerda que se cerró el aviso. Un fallo, hasta la siguiente ingesta;
        # una fuente parada, hasta que vuelva a publicar: si no, reaparecería cada dos horas
        # diciendo lo mismo.
        d["clave_aviso"] = f"{d['fuente']}|{d['iniciado_en']}"
        if not d["en_curso"] and not d["ok"]:
            d["problema"] = "fallo"
            d["aviso"] = (explicar_fallo(None) if d["terminado_en"] is None
                          else "falló la última búsqueda — " + explicar_fallo(d["error"]))
        elif not d["en_curso"]:
            # La otra cosa que sí es un problema: que la fuente misma no publique. El feed
            # nacional de PLACSP se paró el 30-nov-2026 y cada búsqueda terminaba bien, con
            # las mismas 183 fichas: sin esto, la aplicación decía «las 5 al día».
            frescura, comprobado = frescuras.get(d["fuente"], (None, None))
            parada = _parada(d["fuente"], frescura, comprobado)
            if parada:
                d["problema"] = "parada"
                d["clave_aviso"] = f"{d['fuente']}|parada|{frescura}"
                d["aviso"] = (
                    f"no publica nada nuevo desde el {parada['desde']} (hace "
                    f"{parada['dias']} días). Es la fuente la que está parada, no la "
                    "aplicación: lo que publique se traerá en cuanto vuelva")
        salida.append(d)
    return salida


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


# --- Favoritos ----------------------------------------------------------------------
#
# Empresas y organismos que se quieren tener a mano. Van en la base, como el triaje: son
# decisiones de quien usa la herramienta y tienen que sobrevivir a reinstalar la app.

TIPOS_FAVORITO = ("empresa", "organismo")


def clave_favorito(tipo: str, nombre: str | None) -> str | None:
    if tipo == "empresa":
        return normalizar_empresa(nombre)
    return (nombre or "").strip() or None


def favoritos(con: sqlite3.Connection) -> dict:
    """Los favoritos de cada tipo, por orden alfabético, que es como se buscan."""
    salida: dict = {t: [] for t in TIPOS_FAVORITO}
    for f in con.execute(
            "SELECT tipo, clave, nombre FROM favoritos ORDER BY nombre COLLATE NOCASE"):
        salida[f["tipo"]].append({"nombre": f["nombre"], "clave": f["clave"]})
    return salida


def claves_favoritas(con: sqlite3.Connection, tipo: str) -> set[str]:
    return {f[0] for f in con.execute("SELECT clave FROM favoritos WHERE tipo = ?", (tipo,))}


def fijar_favorito(con: sqlite3.Connection, tipo: str, nombre: str, favorito: bool) -> dict:
    """Añade o quita un favorito. Devuelve todos, para repintar los botones de una vez."""
    if tipo not in TIPOS_FAVORITO:
        raise ValueError(f"tipo no válido: {tipo}. Válidos: {', '.join(TIPOS_FAVORITO)}")
    clave = clave_favorito(tipo, nombre)
    if not clave:
        raise ValueError("falta el nombre")
    if favorito:
        con.execute(
            """INSERT INTO favoritos (tipo, clave, nombre, creado_en) VALUES (?, ?, ?, ?)
               ON CONFLICT(tipo, clave) DO UPDATE SET nombre = excluded.nombre""",
            (tipo, clave, nombre.strip(), db.ahora()))
    else:
        con.execute("DELETE FROM favoritos WHERE tipo = ? AND clave = ?", (tipo, clave))
    con.commit()
    return favoritos(con)


def _fichas_del_ambito(ambito: Ambito | None) -> tuple[str, list]:
    """Las fichas sobre las que se hace el ranking, una vez cada una.

    Sin ámbito son las que casan con algún perfil, como fue siempre la pestaña. Se
    deduplica aquí y no con un `GROUP BY l.id` sobre el cruce porque, además, es lo que
    decide por dónde entra la consulta (ver `competencia`).
    """
    if ambito is None or not (ambito.perfil or ambito.categoria):
        return "SELECT DISTINCT licitacion_id AS lid FROM matches", []
    sub, params = ambito.fichas()
    return f"SELECT lid FROM ({sub})", params


def _emparejar_nifs(adjudicatario: str | None, nif_adjudicatario: str | None) -> list[tuple[str, str | None]]:
    """Devuelve `[(empresa, nif_o_None), ...]` emparejando nombres y NIFs cuando cuadran."""
    nombres = empresas_en(adjudicatario)
    if not nombres:
        return []
    nifs = empresas_en(nif_adjudicatario) if nif_adjudicatario else []
    if len(nifs) == len(nombres):
        return list(zip(nombres, nifs))
    if len(nombres) == 1 and len(nifs) == 1:
        return [(nombres[0], nifs[0])]
    return [(n, None) for n in nombres]


def _ranking_empresas(filas, limite: int) -> tuple[list[dict], int]:
    """Agrupa por empresa —con sus variantes de razón social y NIF/CIF— y ordena.

    Lo comparten la pestaña Adjudicatarios y el bloque «Quién gana» de la Analítica: si
    cada uno agrupara a su manera, la misma empresa saldría con dos cifras distintas.
    Si dos variantes distintas comparten NIF/CIF (`nif_adjudicatario`), se fusionan en la
    misma empresa aunque hayan cambiado de denominación o usen abreviaturas.
    """
    claves: dict[str, str | None] = {}
    nif_a_clave: dict[str, str] = {}
    clave_a_canonica: dict[str, str] = {}

    def canonica(c: str) -> str:
        while clave_a_canonica.get(c, c) != c:
            c = clave_a_canonica[c]
        return c

    # Primera pasada ligera: enlazar claves normalizadas que compartan el mismo NIF/CIF.
    filas_lista = list(filas)
    for f in filas_lista:
        nif_raw = f["nif_adjudicatario"] if "nif_adjudicatario" in f.keys() else None
        if not nif_raw:
            continue
        for nombre, nif in _emparejar_nifs(f["adjudicatario"], nif_raw):
            if not nif:
                continue
            if nombre not in claves:
                claves[nombre] = normalizar_empresa(nombre)
            c = claves[nombre]
            if not c:
                continue
            prev = nif_a_clave.get(nif)
            if prev is None:
                nif_a_clave[nif] = c
            else:
                cp, cc = canonica(prev), canonica(c)
                if cp != cc:
                    # Preferimos la clave más larga como representante canónico.
                    ganador, perdedor = (cp, cc) if len(cp) >= len(cc) else (cc, cp)
                    clave_a_canonica[perdedor] = ganador

    agrupado: dict[str, dict] = {}
    for f in filas_lista:
        nif_raw = f["nif_adjudicatario"] if "nif_adjudicatario" in f.keys() else None
        pares = _emparejar_nifs(f["adjudicatario"], nif_raw)
        # Con varias ganadoras, el contrato cuenta para cada una y el importe se reparte a
        # partes iguales: la fila no dice cuánto se llevó cada cual, y dárselo entero a
        # todas multiplicaría el mercado.
        importe = (f["importe"] or 0) / len(pares) if pares else 0
        g = f["g"] if "g" in f.keys() else None
        for nombre, nif in pares:
            if nombre not in claves:
                # Memorizado: en toda la IT son decenas de miles de filas y unos pocos
                # miles de nombres, y cada normalización son veinte expresiones regulares.
                claves[nombre] = normalizar_empresa(nombre)
            clave = claves[nombre]
            if not clave:
                continue
            clave = canonica(clave)
            entrada = agrupado.setdefault(
                clave, {"empresa": nombre, "contratos": 0, "importe": 0.0,
                        "organos": set(), "variantes": set(), "nifs": set(), "_importes": {}}
            )
            if g is None:
                entrada["contratos"] += 1
                entrada["importe"] += importe
            else:
                # Por expediente: un contrato de ocho lotes ganados por la misma empresa
                # es UN contrato, y su importe es el mayor publicado, no la suma de
                # anuncios.
                previo = entrada["_importes"].get(g)
                if previo is None:
                    entrada["contratos"] += 1
                entrada["_importes"][g] = max(previo or 0, importe)
            if f["organo"]:
                entrada["organos"].add(f["organo"])
            entrada["variantes"].add(nombre)
            if nif:
                entrada["nifs"].add(nif)

    salida = []
    for datos in agrupado.values():
        # Se muestra la variante más larga: suele ser la razón social completa.
        datos["empresa"] = max(datos["variantes"], key=len)
        datos["organos"] = len(datos["organos"])
        datos["nifs"] = sorted(datos["nifs"])
        importes = datos.pop("_importes")
        if importes:
            datos["importe"] = sum(importes.values())
        datos.pop("variantes")
        salida.append(datos)
    salida.sort(key=lambda d: (-d["contratos"], -d["importe"]))
    return salida[:limite], len(salida)


def competencia(con: sqlite3.Connection, *, ambito: Ambito | None = None,
                limite: int = 20) -> list[dict]:
    """Quién se está llevando estos contratos y por cuánto.

    Sale gratis del historial y probablemente vale más que las alertas de lo nuevo:
    dice contra quién se compite, a qué precios y en qué organismos.

    En la aplicación esto es la pestaña «Adjudicatarios» (`/api/adjudicatarios`); el
    nombre de aquí se quedó del original y no lo ve nadie desde fuera. Con `ambito` se
    mira un perfil concreto o una temática del mercado en lugar de todos los perfiles.
    """
    return adjudicatarios(con, ambito=ambito, limite=limite)["items"]


def adjudicatarios(con: sqlite3.Connection, *, ambito: Ambito | None = None,
                   q: str | None = None, limite: int = 20) -> dict:
    """El ranking de `competencia`, con buscador y con cuántas empresas hay.

    La pestaña Organismos tenía buscador y Adjudicatarios no, y el ranking enseña las
    treinta primeras: una empresa con dos contratos no había forma de encontrarla. Se
    busca sin acentos ni mayúsculas, como en Organismos, sobre el nombre que se enseña
    y sobre la razón social ya normalizada, para que «s2 grupo slu» encuentre «S2 GRUPO
    SOLUCIONES DE SEGURIDAD, S.L.U.». El puesto y las cifras son los del ranking entero:
    buscar filtra, no recalcula.
    """
    # Deduplicar por licitación no es opcional: sin ello, una que casa con dos
    # perfiles se contaba dos veces y el ranking no cuadraba con su propio
    # desglose (Vodafone salía con 6 contratos y al abrirlo mostraba 4). Se hace
    # con un DISTINCT sobre `matches` en lugar de un `GROUP BY l.id` sobre el
    # cruce, porque además de deduplicar es lo que decide por dónde entra la
    # consulta: partiendo de las ~3.000 filas de `matches` y buscando cada
    # licitación por clave primaria, en vez de recorrer las 450.000 de
    # `licitaciones`. Es la misma lección que `contratos_de`: 4,6 s -> 0,03 s.
    sub, params = _fichas_del_ambito(ambito)
    filas = con.execute(
        f"""SELECT l.adjudicatario, l.nif_adjudicatario,
                  COALESCE(l.importe_adjudicacion, l.importe_referencia) AS importe,
                  l.organo
             FROM ({sub}) m
             JOIN licitaciones l ON l.id = m.lid
            WHERE l.adjudicatario IS NOT NULL""",
        params,
    ).fetchall()
    todas, distintas = _ranking_empresas(filas, len(filas))
    buscado = _normalizar_busqueda(q)
    clave_buscada = normalizar_empresa(q) if buscado else None
    elegidas = [
        e for e in todas
        if not buscado or buscado in _normalizar_busqueda(e["empresa"])
        or (clave_buscada and clave_buscada in (normalizar_empresa(e["empresa"]) or ""))
    ]
    return {"total": len(elegidas), "distintos": distintas, "items": elegidas[:limite]}


def contratos_de(con: sqlite3.Connection, empresa: str, *,
                 ambito: Ambito | None = None, limite: int = 60) -> list[dict]:
    """Contratos de un adjudicatario, agrupando sus variantes de razón social.

    El filtro fino tiene que hacerse en Python porque la agrupación de razones
    sociales no se puede expresar en SQL. Traer las 99.000 filas adjudicadas de la
    tabla entera para descartarlas aquí tardaba 2,2 segundos; entrando por
    `matches` —o por `categorias`, con una temática— baja a milisegundos, porque son
    unos cientos de filas.

    Se probó además a acotar con un `LIKE` sobre el nombre, y era un error: el LIKE
    va contra la columna sin normalizar, que lleva acentos ("INFORMACIÓN"), mientras
    el término salía de la clave ya normalizada. Perdía variantes de la misma
    empresa y el desglose no cuadraba con el ranking.
    """
    clave = normalizar_empresa(empresa)
    if not clave:
        return []

    sub, params = _fichas_del_ambito(ambito)
    filas = con.execute(
        f"""SELECT l.id, l.objeto, l.organo, l.adjudicatario, l.fecha_adjudicacion,
                  l.fecha_fin_prevista, l.url_detalle,
                  COALESCE(l.importe_adjudicacion, l.importe_referencia) AS importe
             FROM licitaciones l
            WHERE l.adjudicatario IS NOT NULL
              AND l.id IN ({sub})
            ORDER BY l.fecha_adjudicacion DESC, l.id ASC""",
        params,
    ).fetchall()
    salida = [dict(f) for f in filas
              if any(normalizar_empresa(p) == clave for p in empresas_en(f["adjudicatario"]))]
    return salida[:limite]


def motivos_descarte(con: sqlite3.Connection) -> list[dict]:
    """Por qué se descarta, para afinar los perfiles con datos en vez de a ojo.

    Cuenta expedientes, como el resto de la aplicación. El triaje se guarda en todos
    los anuncios del expediente (ver `db.ids_del_grupo`), así que contar filas de
    `revisiones` diría "4 descartadas por importe bajo" donde hubo una sola decisión
    sobre una licitación con cuatro anuncios.
    """
    return [
        dict(f)
        for f in con.execute(
            f"""SELECT motivo, COUNT(*) AS total FROM (
                    SELECT COALESCE(r.motivo_descarte, '(sin motivo)') AS motivo,
                           {_GRUPO} AS g
                      FROM revisiones r
                      JOIN licitaciones l ON l.id = r.licitacion_id
                     WHERE r.estado = 'descartado'
                     GROUP BY g, motivo
                )
                GROUP BY motivo ORDER BY total DESC"""
        )
    ]


# Ventana de vencimiento. La fecha de fin es la publicada o, si no hay, la estimada (ver
# `model.fin_estimado`): es lo que hace que un contrato del feed de plataformas agregadas
# —que no publica la adjudicación— entre en las ventanas.
#
# Sin `substr()`: el `+1 day` del extremo superior es lo que conserva su semántica,
# porque las fechas pueden traer hora: '2027-02-11T10:00' vence el 11 de febrero y tiene
# que entrar en la ventana que acaba ese día. El `>= date('now')` descarta además los
# nulos por sí solo.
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
EN_VENTANA = (
    f"{FIN_SQL} >= date('now')"
    f" AND {FIN_SQL} < date('now', ?, '+1 day')"
)

# Cuánto se fía uno de cada fecha de fin: dentro de un expediente manda la publicada
# sobre la estimada, y la estimada sobre la aproximada, aunque sean más tempranas.
_RANGO_ORIGEN_FIN = {ORIGEN_FIN_PUBLICADA: 0, ORIGEN_FIN_ESTIMADA: 1, ORIGEN_FIN_APROXIMADA: 2}


def _clave_mejor_fin(a) -> tuple:
    """Para `max()`: la fecha más fiable y, a igual fiabilidad, la más tardía."""
    return (-_RANGO_ORIGEN_FIN.get(a["fin_origen"], 3), a["fecha_fin"] or "", a["id"])


# Las ventanas de los botones de Vencimientos, en meses.
VENTANAS_VENCIMIENTO = (3, 6, 12, 24)
# «Vencidos hace poco»: lo que acabó en estos últimos meses. Si nadie ha visto todavía el
# pliego de la renovación, es el cliente más caliente de la lista.
MESES_VENCIDOS = 6
# «Sin fecha de fin»: adjudicaciones de estos últimos años de las que no se sabe ni
# estimar cuándo acaban, porque la fuente no da la duración (o no da ninguna fecha de la
# que partir). No se les inventa una; se listan aparte, de la más antigua a la más
# reciente, que es lo más parecido a «la que antes toca renovar» sin adivinar.
ANIOS_SIN_FECHA = 4
LIMITE_SECCION_PROSPECCION = 100
# «siguiendo» lleva el expediente al apartado «Vencimientos que sigues» de Siguiendo.
ESTADOS_PROSPECCION = ("pendiente", "siguiendo", "descartado")


def _expedientes_prospeccion(con: sqlite3.Connection, perfil: str | None) -> list[dict]:
    """Un registro por EXPEDIENTE que case con tus perfiles (o con uno), con lo que hace
    falta para prospectar: incumbente, importe, fin y en qué punto está el contacto.

    Por expediente y no por anuncio: un contrato con prórroga publicada son dos anuncios
    con dos fechas de fin, y se le llama una vez. Manda el fin más tardío. Entrando por
    `matches` son unos pocos miles de filas, así que se agrupa en Python.

    El `CROSS JOIN` es lo que obliga a SQLite a entrar por `matches`: con un JOIN normal
    y el `GROUP BY l.id` prefería recorrer las 730.000 licitaciones en orden de id, y la
    pestaña tardaba 17 s en lugar de centésimas.
    """
    filtro, params = ("AND m.perfil = ?", [perfil]) if perfil else ("", [])
    filas = con.execute(
        f"""SELECT {_GRUPO} AS clave, l.id, l.objeto, l.organo, l.nif_organo, l.ccaa,
                   l.fuente, l.url_detalle, l.adjudicatario, l.fecha_adjudicacion,
                   l.duracion_meses, l.fecha_inicio_ejecucion, l.fecha_fin_prevista,
                   {FIN_SQL} AS fecha_fin, {ORIGEN_FIN_SQL} AS fin_origen,
                   {BASE_FIN_SQL} AS fin_base,
                   l.fecha_publicacion, l.expediente, l.cpv, l.tipo_contrato,
                   l.procedimiento, l.descripcion,
                   l.num_ofertas, l.prorroga_texto, l.prorroga_meses,
                   l.organo_telefono, l.organo_email, l.nivel_admin, l.organo_padre,
                   COALESCE(l.importe_adjudicacion, l.importe_referencia) AS importe,
                   group_concat(DISTINCT m.perfil) AS perfil,
                   COALESCE(r.estado, 'nuevo') AS revision
              FROM matches m
             CROSS JOIN licitaciones l ON l.id = m.licitacion_id
              LEFT JOIN revisiones r ON r.licitacion_id = l.id
             WHERE 1 = 1 {filtro}
             GROUP BY m.licitacion_id""", params).fetchall()

    grupos: dict[str, list[dict]] = {}
    for f in filas:
        grupos.setdefault(f["clave"], []).append(dict(f))
    estados = {f["clave"]: dict(f) for f in con.execute(
        "SELECT clave, estado, nota, actualizado_en FROM prospeccion")}

    salida = []
    for clave, anuncios in grupos.items():
        # El triaje se guarda en todos los anuncios del expediente; con que uno esté
        # descartado, el expediente lo está.
        if any(a["revision"] == "descartado" for a in anuncios):
            continue
        con_fin = [a for a in anuncios if a["fecha_fin"]]
        por_adjudicacion = sorted(
            anuncios, key=lambda a: (a["fecha_adjudicacion"] or "", a["fecha_publicacion"] or "",
                                     a["id"]), reverse=True)
        base = max(con_fin, key=_clave_mejor_fin) if con_fin else por_adjudicacion[0]
        e = dict(base)
        e.pop("revision")
        e["clave"] = clave
        e["adjudicatario"] = base["adjudicatario"] or next(
            (a["adjudicatario"] for a in por_adjudicacion if a["adjudicatario"]), None)
        for campo_extra in ("num_ofertas", "prorroga_texto", "prorroga_meses",
                            "organo_telefono", "organo_email", "nivel_admin", "organo_padre"):
            if e.get(campo_extra) is None:
                e[campo_extra] = next(
                    (a[campo_extra] for a in por_adjudicacion if a.get(campo_extra) is not None),
                    None,
                )
        e["fecha_adjudicacion"] = por_adjudicacion[0]["fecha_adjudicacion"]
        e["primera_publicacion"] = min(
            (a["fecha_publicacion"] for a in anuncios if a["fecha_publicacion"]), default=None)
        e["perfil"] = ",".join(sorted(
            {p for a in anuncios for p in (a["perfil"] or "").split(",") if p}))
        e["prospeccion"] = estados.get(clave) or {"clave": clave, "estado": "pendiente",
                                                  "nota": None, "actualizado_en": None}
        salida.append(e)
    return salida


def _clave_organo(e: dict) -> str:
    return e.get("nif_organo") or normalizar(e.get("organo") or "")


def _marcar_renovaciones(expedientes: list[dict]) -> None:
    """Lo primero que el MISMO órgano ha publicado después, en tus perfiles.

    No se usa para quitar nada de la lista —un órgano con dos contratos distintos en el
    mismo perfil daría falsos «ya renovado»—, sino para decirlo en la tarjeta y que se
    vea de un vistazo si la renovación ya ha salido.
    """
    por_organo: dict[str, list[dict]] = {}
    for e in expedientes:
        if e["primera_publicacion"]:
            por_organo.setdefault(_clave_organo(e), []).append(e)
    for lista in por_organo.values():
        lista.sort(key=lambda e: e["primera_publicacion"])
    for e in expedientes:
        e["renovacion"] = None
        if not e["primera_publicacion"]:
            continue
        perfiles = set(e["perfil"].split(","))
        for otro in por_organo.get(_clave_organo(e), []):
            if (otro["primera_publicacion"] > e["primera_publicacion"]
                    and perfiles & set(otro["perfil"].split(","))):
                e["renovacion"] = {"id": otro["id"], "objeto": otro["objeto"],
                                   "publicada": otro["primera_publicacion"]}
                break


# Dónde mira el buscador de Vencimientos. Lleva el incumbente y la nota de la llamada,
# que es lo que se busca en una lista de prospección («¿qué le vence a X?», «Marta»).
_CAMPOS_BUSQUEDA_PROSPECCION = ("objeto", "organo", "adjudicatario", "expediente",
                                "descripcion", "cpv")


def _casa_busqueda_prospeccion(e: dict, palabras: list[str]) -> bool:
    """Si el expediente lleva TODAS las palabras buscadas, sin mirar tildes ni mayúsculas,
    en cualquiera de sus campos: «limpieza madrid» casa aunque cada una vaya en uno."""
    texto = _normalizar_busqueda(" ".join(
        [str(e.get(c) or "") for c in _CAMPOS_BUSQUEDA_PROSPECCION]
        + [e["prospeccion"].get("nota") or ""]))
    return all(p in texto for p in palabras)


def vencimientos(con: sqlite3.Connection, *, meses: int = 6, limite: int = 200,
                 perfil: str | None = None, ver_descartados: bool = False,
                 q: str | None = None,
                 limite_apartados: int | None = LIMITE_SECCION_PROSPECCION) -> dict:
    """La lista de prospección: contratos ya adjudicados que vencen pronto.

    Es la lista para llamar ANTES de que salga el pliego, cuando el incumbente aún no
    ha renovado. Tres apartados:

    - `items`: los que vencen en los próximos `meses`. Con fecha de fin publicada o, si
      la fuente no la da, estimada a partir de la duración (`fin_origen` dice cuál y
      `fin_base` desde qué fecha). Sin duración no hay estimación: van a `sin_fecha`.
    - `vencidos`: los que acabaron en los últimos MESES_VENCIDOS meses.
    - `sin_fecha`: adjudicados en los últimos ANIOS_SIN_FECHA años sin fecha de fin.

    `vencidos` y `sin_fecha` se recortan a `limite_apartados` (None, enteros: la
    exportación los lleva todos).

    Cada uno lleva su estado de prospección (pendiente, siguiendo o descartado). Los
    descartados en la prospección se cuentan pero no se listan, salvo con
    `ver_descartados`.

    `q` filtra los tres apartados y sus recuentos (ver `_casa_busqueda_prospeccion`).
    El calendario de renovaciones (`por_mes`) no: es la foto del ámbito entero.
    """
    from . import relicitacion

    expedientes = _expedientes_prospeccion(con, perfil)
    # Las renovaciones se buscan antes de filtrar: «después publicó» tiene que mirar todo
    # lo del órgano, no solo lo que casa con la búsqueda.
    _marcar_renovaciones(expedientes)
    palabras = _normalizar_busqueda(q).split()
    if palabras:
        expedientes = [e for e in expedientes if _casa_busqueda_prospeccion(e, palabras)]
    # Cuándo debería salir el pliego que lo renueva (ver `radar/relicitacion.py`).
    relicitacion.anotar(con, expedientes)

    # Las fronteras las calcula SQLite y no Python, para que sean las mismas fechas que
    # el calendario de renovaciones (`EN_VENTANA`): sumar meses no es trivial en el 31
    # de enero, y dos aritméticas distintas acaban discrepando en un día.
    hoy = con.execute("SELECT date('now')").fetchone()[0]
    ventanas = sorted({*VENTANAS_VENCIMIENTO, int(meses)})
    limites = {m: con.execute("SELECT date('now', ?)", (f"+{m} months",)).fetchone()[0]
               for m in ventanas}
    desde_vencidos = con.execute("SELECT date('now', ?)",
                                 (f"-{MESES_VENCIDOS} months",)).fetchone()[0]
    desde_sin_fecha = con.execute("SELECT date('now', ?)",
                                  (f"-{ANIOS_SIN_FECHA} years",)).fetchone()[0]
    hoy_d = date.fromisoformat(hoy)

    def dias(fin: str) -> int:
        return (date.fromisoformat(fin[:10]) - hoy_d).days

    futuros, vencidos, sin_fecha = [], [], []
    for e in expedientes:
        fin = e["fecha_fin"]
        if fin:
            if fin[:10] >= hoy:
                e["dias_para_vencer"] = dias(fin)
                futuros.append(e)
            elif fin[:10] >= desde_vencidos:
                e["dias_para_vencer"] = dias(fin)
                vencidos.append(e)
        elif e["adjudicatario"] and (e["fecha_adjudicacion"] or e["primera_publicacion"]
                                     or "")[:10] >= desde_sin_fecha:
            sin_fecha.append(e)

    def descartado(e: dict) -> bool:
        return e["prospeccion"]["estado"] == "descartado"

    en_ventana = [e for e in futuros if e["fecha_fin"][:10] <= limites[meses]]
    # Lo descartado en la prospección se cuenta, para poder decir «3 descartados» y
    # ofrecer verlos, pero no se lista.
    ocultos = sum(descartado(e) for e in en_ventana + vencidos + sin_fecha)
    if not ver_descartados:
        futuros = [e for e in futuros if not descartado(e)]
        en_ventana = [e for e in en_ventana if not descartado(e)]
        vencidos = [e for e in vencidos if not descartado(e)]
        sin_fecha = [e for e in sin_fecha if not descartado(e)]

    en_ventana.sort(key=lambda e: (e["fecha_fin"], -(e["importe"] or 0), e["id"]))
    vencidos.sort(key=lambda e: (e["fecha_fin"], e["id"]), reverse=True)
    sin_fecha.sort(key=lambda e: ((e["fecha_adjudicacion"] or e["primera_publicacion"] or ""),
                                  e["id"]))

    return {
        "total": len(en_ventana),
        "importe_total": sum(e["importe"] or 0 for e in en_ventana),
        "meses": meses,
        "perfil": perfil,
        "q": " ".join(palabras) or None,
        "items": en_ventana[:limite],
        # Recuento de cada ventana, para poder comparar de un vistazo sin cambiar de
        # selección una por una. Sale de la misma lista, así que no puede descuadrar.
        "por_ventana": [
            {"meses": m,
             "total": sum(1 for e in futuros if e["fecha_fin"][:10] <= limites[m]),
             "importe": sum(e["importe"] or 0 for e in futuros
                            if e["fecha_fin"][:10] <= limites[m])}
            for m in VENTANAS_VENCIMIENTO
        ],
        "por_mes": vencimientos_por_mes(con, Ambito.de(perfil=perfil) if perfil else None),
        "vencidos": vencidos[:limite_apartados],
        "vencidos_total": len(vencidos),
        "meses_vencidos": MESES_VENCIDOS,
        "sin_fecha": sin_fecha[:limite_apartados],
        "sin_fecha_total": len(sin_fecha),
        "anios_sin_fecha": ANIOS_SIN_FECHA,
        "descartados_ocultos": 0 if ver_descartados else ocultos,
    }


def fijar_prospeccion(con: sqlite3.Connection, clave: str, *, estado: str | None = None,
                      nota: str | None = None) -> dict:
    """Apunta en qué punto está la prospección de un expediente."""
    if not clave:
        raise ValueError("falta la clave del expediente")
    if estado is not None and estado not in ESTADOS_PROSPECCION:
        raise ValueError(f"estado no válido: {estado}. Válidos: {', '.join(ESTADOS_PROSPECCION)}")
    # Cada cambio toca SOLO su columna, en una sola sentencia. Leer la fila y escribirla
    # entera perdía la nota: el servidor atiende cada petición en su hilo, y cambiar el
    # estado justo al terminar de escribir la nota manda las dos a la vez.
    columnas = {k: v for k, v in (("estado", estado), ("nota", nota)) if v is not None}
    if "nota" in columnas:
        columnas["nota"] = columnas["nota"].strip() or None
    if columnas:
        con.execute(
            f"""INSERT INTO prospeccion (clave, estado, nota, actualizado_en)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(clave) DO UPDATE SET
                    {", ".join(f"{c} = excluded.{c}" for c in columnas)},
                    actualizado_en = excluded.actualizado_en""",
            (clave, columnas.get("estado", "pendiente"), columnas.get("nota"), db.ahora()))
        con.commit()
    fila = con.execute("SELECT estado, nota FROM prospeccion WHERE clave = ?",
                       (clave,)).fetchone()
    return {"clave": clave, "estado": fila["estado"] if fila else "pendiente",
            "nota": fila["nota"] if fila else None}


_NOMBRE_BASE_FIN = {
    "formalizacion": "formalización del contrato",
    "anuncio_adjudicacion": "anuncio de adjudicación",
    "publicacion": "publicación de la licitación",
}


def _dd_mm_aaaa(iso: str | None) -> str:
    return f"{iso[8:10]}/{iso[5:7]}/{iso[:4]}" if iso and len(iso) >= 10 else ""


def explicar_fin(e: dict) -> str:
    """De dónde sale la fecha de fin de un expediente, en una frase para el Excel."""
    from .model import _sumar_meses

    fin, origen, dur = e.get("fecha_fin"), e.get("fin_origen"), e.get("duracion_meses")
    if not fin:
        return "Sin fecha: la fuente no publica la duración del contrato"
    meses = f"{round(dur)} meses" if dur else ""
    if origen == ORIGEN_FIN_PUBLICADA:
        for nombre, base in (("Inicio de ejecución", e.get("fecha_inicio_ejecucion")),
                             ("Adjudicación", e.get("fecha_adjudicacion"))):
            if base and dur and _sumar_meses(base, dur) == fin[:10]:
                return f"{nombre} ({_dd_mm_aaaa(base)}) + {meses}"
        return "Publicada por la fuente"
    tipo, _, base = (e.get("fin_base") or "").partition(":")
    texto = f"{_NOMBRE_BASE_FIN.get(tipo, tipo).capitalize()} ({_dd_mm_aaaa(base)}) + {meses}"
    if origen == ORIGEN_FIN_APROXIMADA:
        texto += ". Se adelanta a la real lo que tardó la adjudicación (suelen ser 2-6 meses)"
    return texto


_ETIQUETA_ORIGEN_FIN = {ORIGEN_FIN_PUBLICADA: "Publicada", ORIGEN_FIN_ESTIMADA: "Estimada",
                        ORIGEN_FIN_APROXIMADA: "Aproximada"}
_ETIQUETA_SEGUIMIENTO = {"pendiente": "Pendiente", "siguiendo": "Siguiendo",
                         "descartado": "Descartado"}


def _columnas_prospeccion():
    from .excel import ENLACE, ENTERO, EUROS, FECHA, Columna

    return [
        Columna("Vence", FECHA, 11), Columna("Días", ENTERO, 7),
        Columna("Fecha de fin", ancho=11), Columna("Cómo se ha calculado", ancho=46),
        Columna("Objeto", ancho=60), Columna("Descripción", ancho=60),
        Columna("Órgano", ancho=40), Columna("NIF del órgano", ancho=13),
        Columna("Comunidad", ancho=16), Columna("Incumbente", ancho=36),
        Columna("Importe (€)", EUROS, 14), Columna("Duración (meses)", ENTERO, 9),
        Columna("Prórroga", ancho=26), Columna("Ofertas", ENTERO, 9),
        Columna("Adjudicada", FECHA, 11), Columna("Primera publicación", FECHA, 11),
        Columna("Expediente", ancho=18), Columna("Tipo de contrato", ancho=14),
        Columna("Procedimiento", ancho=16), Columna("CPV", ancho=14),
        Columna("Perfil", ancho=20), Columna("Fuente", ancho=16),
        Columna("Teléfono órgano", ancho=16), Columna("Email órgano", ancho=28),
        Columna("Publicado después por el órgano", ancho=40),
        Columna("Relicitación esperada", ancho=16), Columna("Confianza", ancho=10),
        Columna("Por qué", ancho=40),
        Columna("Seguimiento", ancho=11), Columna("Nota", ancho=30),
        Columna("Ficha oficial", ENLACE, 40),
    ]


def _fila_prospeccion(e: dict) -> list:
    renovacion = e.get("renovacion") or {}
    return [
        e.get("fecha_fin"), e.get("dias_para_vencer"),
        _ETIQUETA_ORIGEN_FIN.get(e.get("fin_origen"), ""), explicar_fin(e),
        e["objeto"], e.get("descripcion"), e["organo"], e.get("nif_organo"), e["ccaa"],
        e["adjudicatario"], round(e["importe"], 2) if e["importe"] else None,
        round(e["duracion_meses"]) if e["duracion_meses"] else None,
        e.get("prorroga_texto"), e.get("num_ofertas"),
        e["fecha_adjudicacion"], e.get("primera_publicacion"), e.get("expediente"),
        e.get("tipo_contrato"), e.get("procedimiento"), e.get("cpv"),
        e["perfil"].replace(",", " · "), e["fuente"],
        e.get("organo_telefono"), e.get("organo_email"),
        (f"{renovacion['objeto']} ({_dd_mm_aaaa(renovacion.get('publicada'))})"
         if renovacion.get("objeto") else None),
        *((r["texto"], r["confianza"], r["motivo"]) if (r := e.get("relicitacion"))
          else (None, None, None)),
        _ETIQUETA_SEGUIMIENTO.get(e["prospeccion"]["estado"], e["prospeccion"]["estado"]),
        e["prospeccion"]["nota"], e["url_detalle"],
    ]


def prospeccion_excel(con: sqlite3.Connection, *, meses: int = 6, perfil: str | None = None,
                      ver_descartados: bool = False, q: str | None = None) -> bytes:
    """La lista de Vencimientos en un `.xlsx`: la ventana elegida, lo vencido hace poco y
    lo que no tiene fecha, cada cosa en su hoja y entera, sin el recorte de la pantalla.
    Con `q`, solo lo que casa con la búsqueda, como en pantalla."""
    from .excel import Hoja, libro

    v = vencimientos(con, meses=meses, perfil=perfil, limite=100_000,
                     ver_descartados=ver_descartados, q=q, limite_apartados=None)
    columnas = _columnas_prospeccion()
    hojas = [
        Hoja(f"Vencen en {meses} meses", columnas, [_fila_prospeccion(e) for e in v["items"]]),
        Hoja(f"Vencidos ({v['meses_vencidos']} meses)", columnas,
             [_fila_prospeccion(e) for e in v["vencidos"]]),
        Hoja("Sin fecha", columnas, [_fila_prospeccion(e) for e in v["sin_fecha"]]),
    ]
    return libro(hojas)


MESES_CALENDARIO_RENOVACIONES = 12
INCUMBENTES_POR_MES = 3


def _filas_vencimientos_por_mes(con, ambito: "Ambito | None", meses: int) -> list:
    """Cada expediente que acaba dentro de los próximos `meses`, con su fin más tardío
    (`fin`, el mes; `fin_dia`, la fecha) y un incumbente."""
    entrada, params = _entrada_expedientes(ambito)
    return [
        {"g": f["g"], "fin": (f["fin_dia"] or "")[:7] or None, "fin_dia": f["fin_dia"],
         "inc": f["inc"]}
        for f in con.execute(
            f"SELECT g, MAX(fin_dia) AS fin_dia, MAX(inc) AS inc FROM ("
            f"  SELECT {_GRUPO} AS g, substr({FIN_SQL}, 1, 10) AS fin_dia,"
            "          l.adjudicatario AS inc"
            f"  {entrada} AND {EN_VENTANA}) GROUP BY g",
            params + [f"+{int(meses)} months"],
        )
    ]


def vencimientos_por_mes(con: sqlite3.Connection, ambito: "Ambito | None" = None,
                         meses: int = MESES_CALENDARIO_RENOVACIONES) -> list[dict]:
    """El calendario de renovaciones: cuántos contratos acaban cada uno de los próximos
    meses, y de quién son.

    Uno por EXPEDIENTE, con su fin más tardío: un contrato con prórroga publicada no
    vence dos veces. Los doce meses salen siempre, también los vacíos, porque un mes sin
    nada que renovar también es una respuesta. Sin suma de importes por el mismo motivo
    que el resto de la Analítica.
    """
    filas = _filas_vencimientos_por_mes(con, ambito, meses)
    hoy = date.today()
    calendario = []
    for i in range(meses):
        anio, mes = hoy.year + (hoy.month - 1 + i) // 12, (hoy.month - 1 + i) % 12 + 1
        calendario.append({"mes": f"{anio}-{mes:02d}", "contratos": 0, "_inc": {}})
    por_mes = {c["mes"]: c for c in calendario}
    claves: dict = {}
    for f in filas:
        c = por_mes.get(f["fin"])
        if c is None:
            continue
        c["contratos"] += 1
        if f["inc"]:
            if f["inc"] not in claves:
                claves[f["inc"]] = normalizar_empresa(f["inc"])
            clave = claves[f["inc"]]
            nombre, n = c["_inc"].get(clave, (f["inc"], 0))
            c["_inc"][clave] = (max(nombre, f["inc"], key=len), n + 1)
    for c in calendario:
        orden = sorted(c.pop("_inc").values(), key=lambda x: (-x[1], x[0]))
        c["incumbentes"] = [{"empresa": e, "contratos": n} for e, n in orden[:INCUMBENTES_POR_MES]]
    return calendario


def historial(con: sqlite3.Connection, licitacion_id: int) -> list[dict]:
    """Las versiones de una licitación, en el orden en que ocurrieron.

    Se ordena por la fecha de la fuente y no por `detectado_en`, que en el histórico
    es la misma para todas. El desempate por `id` no es decorativo: PLACSP publica
    fechas sin hora, y dos cambios del mismo día empatarían dejando el orden a merced
    del planificador de SQLite.
    """
    return [
        dict(f)
        for f in con.execute(
            """SELECT estado, estado_anterior, importe_referencia, adjudicatario,
                      detectado_en, fecha_cambio
                 FROM licitaciones_versiones
                WHERE licitacion_id = ?
                ORDER BY COALESCE(fecha_cambio, detectado_en), id""",
            (licitacion_id,),
        )
    ]


def para_csv(con: sqlite3.Connection, **filtros) -> tuple[list[str], list[list]]:
    filtros.setdefault("limite", 100000)
    datos = bandeja(con, **filtros)
    columnas = [
        "perfil", "puntuacion", "estado_revision", "dias_restantes", "organo", "objeto",
        "importe_referencia", "fecha_limite_presentacion", "fecha_publicacion", "estado",
        "procedimiento", "ccaa", "expediente", "cpv", "fuente", "url_detalle", "motivo",
        "adjudicatario", "notas",
    ]
    filas = []
    for item in datos["items"]:
        filas.append([
            " ".join(item[c]) if isinstance(item.get(c), list) else item.get(c, "")
            for c in columnas
        ])
    return columnas, filas


def _criterios_texto(item: dict) -> str:
    pp, pt = item.get("peso_precio"), item.get("peso_tecnico")
    if pp is None and pt is None:
        return ""
    partes = []
    if pp is not None:
        partes.append(f"Precio {round(pp)}%")
    if pt is not None and pt > 0:
        partes.append(f"Técnico {round(pt)}%")
    return " · ".join(partes)


def _columnas_bandeja_excel():
    from .excel import ENLACE, ENTERO, EUROS, FECHA, Columna

    return [
        Columna("Perfil", ancho=22), Columna("Estado triaje", ancho=13),
        Columna("Días restantes", ENTERO, 10), Columna("Fin de plazo", FECHA, 12),
        Columna("Publicada", FECHA, 12), Columna("Objeto", ancho=56),
        Columna("Órgano", ancho=38), Columna("Nivel admin", ancho=22),
        Columna("Comunidad", ancho=16), Columna("Importe (€)", EUROS, 14),
        Columna("Criterios", ancho=22), Columna("Ofertas", ENTERO, 9),
        Columna("Estado", ancho=13), Columna("Procedimiento", ancho=18),
        Columna("Expediente", ancho=18), Columna("CPV", ancho=16),
        Columna("Adjudicatario", ancho=30), Columna("Importe adjudicado (€)", EUROS, 15),
        Columna("Prórroga", ancho=24), Columna("Fuente", ancho=18),
        Columna("Por qué ha entrado", ancho=36), Columna("Notas", ancho=30),
        Columna("Ficha oficial", ENLACE, 40),
    ]


def _fila_bandeja_excel(it: dict) -> list:
    imp = it.get("importe_lotes") if it.get("importe_lotes") is not None else it.get("importe_referencia")
    return [
        (it.get("perfil") or "").replace(",", " · "),
        it.get("estado_revision"),
        it.get("dias_restantes"),
        it.get("fecha_limite_presentacion"),
        it.get("primera_publicacion") or it.get("fecha_publicacion"),
        it.get("objeto"),
        it.get("organo"),
        it.get("nivel_admin"),
        it.get("ccaa"),
        round(imp, 2) if imp else None,
        _criterios_texto(it),
        it.get("num_ofertas"),
        it.get("estado"),
        it.get("procedimiento"),
        it.get("expediente"),
        " ".join(it.get("cpv") or []) if isinstance(it.get("cpv"), list) else it.get("cpv"),
        it.get("adjudicatario"),
        round(it["importe_adjudicacion"], 2) if it.get("importe_adjudicacion") else None,
        it.get("prorroga_texto"),
        it.get("fuente"),
        it.get("motivo"),
        it.get("notas"),
        it.get("url_detalle"),
    ]


def bandeja_excel(con: sqlite3.Connection, **filtros) -> bytes:
    """Exporta la Bandeja con los mismos filtros aplicados en un `.xlsx` nativo."""
    from .excel import Hoja, libro

    filtros.setdefault("limite", 100_000)
    datos = bandeja(con, **filtros)
    return libro([Hoja("Bandeja", _columnas_bandeja_excel(),
                       [_fila_bandeja_excel(it) for it in datos["items"]])])


def siguiendo_excel(con: sqlite3.Connection) -> bytes:
    """Exporta «Siguiendo» en un `.xlsx` con tres hojas: en plazo, cerradas y vencimientos."""
    from .excel import Hoja, libro

    s = siguiendo(con)
    cols_lic = _columnas_bandeja_excel()
    cols_ven = _columnas_prospeccion()
    return libro([
        Hoja("En plazo", cols_lic, [_fila_bandeja_excel(it) for it in s["en_plazo"]]),
        Hoja("Vencidas o cerradas", cols_lic, [_fila_bandeja_excel(it) for it in s["vencidas"]]),
        Hoja("Vencimientos seguidos", cols_ven, [_fila_prospeccion(e) for e in s["vencimientos"]]),
    ])


def organismos_excel(con: sqlite3.Connection, *, ambito: Ambito | None = None,
                     q: str | None = None) -> bytes:
    """Exporta el ranking de Organismos filtrado a `.xlsx`."""
    from .excel import ENTERO, FECHA, Columna, Hoja, libro

    d = organismos(con, ambito=ambito, q=q, limite=100_000)
    cols = [
        Columna("Organismo", ancho=46), Columna("Entidad matriz", ancho=34),
        Columna("Nivel administración", ancho=24), Columna("Expedientes", ENTERO, 12),
        Columna("Abiertos", ENTERO, 10), Columna("Adjudicados", ENTERO, 12),
        Columna("Última publicación", FECHA, 14),
    ]
    filas = [
        [o["organo"], o.get("organo_padre"), o.get("nivel_admin"),
         o["expedientes"], o["abiertos"], o["adjudicados"], o.get("ultimo")]
        for o in d["items"]
    ]
    return libro([Hoja("Organismos", cols, filas)])


def adjudicatarios_excel(con: sqlite3.Connection, *, ambito: Ambito | None = None,
                         q: str | None = None) -> bytes:
    """Exporta el ranking de Adjudicatarios filtrado a `.xlsx`."""
    from .excel import ENTERO, EUROS, Columna, Hoja, libro

    d = adjudicatarios(con, ambito=ambito, q=q, limite=100_000)
    cols = [
        Columna("Empresa", ancho=46), Columna("NIF / CIF", ancho=16),
        Columna("Contratos", ENTERO, 11), Columna("Importe (€)", EUROS, 15),
        Columna("Organismos distintos", ENTERO, 14),
    ]
    filas = [
        [e["empresa"], " · ".join(e.get("nifs") or []),
         e["contratos"], round(e["importe"], 2) if e.get("importe") else None,
         e["organos"]]
        for e in d["items"]
    ]
    return libro([Hoja("Adjudicatarios", cols, filas)])


# --- Analítica -------------------------------------------------------------
#
# Los bloques de la pestaña «Analítica». No responden a «qué hay hoy» —eso es la
# bandeja— sino a las preguntas de patrón: cuándo publica este mercado, a cuánto cierra,
# cuánto tarda en decidirse. Salen del histórico.
#
# Tres decisiones gobiernan todo lo que hay aquí abajo, y las tres se pagaron midiendo:
#
# 1. **La entrada por `matches` se escribe, no se confía al planificador.** Con un filtro
#    de fecha en el WHERE, SQLite prefiere `idx_lic_pub` y recorre las 673.755 filas: 40
#    ms frente a 5 ms, y 486 frente a 335 en frío. Por eso todos los bloques arrancan en
#    `_entrada_expedientes()` y el filtro de perfil va DENTRO del subquery de `matches`,
#    donde usa `idx_match_perfil` (5 ms -> 1 ms).
# 2. **Ninguna cifra de dinero total.** `clave_grupo` no deduplica entre fuentes: medido,
#    126 expedientes (4,6%) están repetidos entre PLACSP y TED y arrastran 1.038 M€, un
#    9,7% de la suma. Y los cinco mayores importes son el 52,4% del total. Cualquier
#    «importe del mercado» sería un número inventado con cara de dato, así que aquí solo
#    hay medianas, tramos y recuentos.
# 3. **Los tramos y las medianas se calculan en Python** sobre la lista de valores que
#    devuelve UNA consulta, no con una consulta por tramo. Es la misma lección que
#    las ventanas de Vencimientos (una pasada en vez de cuatro), y entrando por `matches` la
#    lista son unos miles de filas: la parte caliente es el disco, no el bucle.

# Por debajo de estos mínimos un bloque NO se pinta: en su lugar la pestaña dice qué
# hacer para tener datos. Una mediana de doce casos presentada como una mediana es peor
# que un hueco, y esa es la doctrina del proyecto (ver `vencimientos`).
MINIMO_MESES_CALENDARIO = 12
MINIMO_COMPARABLES_BAJA = 50
MINIMO_EXPEDIENTES_CICLO = 50

# Tramos de importe del expediente, en euros. Los cortes no son redondos por gusto:
# sobre la base real el 54% de los expedientes cae entre 25.000 y 500.000, que es el
# tamaño de operación que este producto pelea de verdad.
TRAMOS_IMPORTE = (25_000, 100_000, 500_000, 1_000_000)

# Tramos de baja de adjudicación (%) y de días de publicación a adjudicación.
TRAMOS_BAJA = (5, 15, 30, 50)
TRAMOS_CICLO = (30, 60, 90, 180)

# Una baja por encima de esto no es una baja: son escalas distintas comparadas entre sí
# —un lote contra el total del acuerdo marco, una anualidad contra tres años—. Medido:
# 262 de 1.739 expedientes con los dos importes caen aquí, y su mediana es del 78%.
BAJA_MAXIMA_CREIBLE = 50.0

# Fronteras de puntuación. La moda de la base es 3,5 con el 41% de las coincidencias, así
# que 5,0 es la única frontera que separa algo: por encima quedan 77 expedientes, que es
# una lista corta que alguien se puede leer.
PUNTUACION_LISTA_CORTA = 5.0
PUNTUACION_INTERMEDIA = 4.0

# Los CPV que son literalmente el producto, no una familia donde podría caer. Se sacan
# aparte porque son los únicos sobre los que merece la pena afinar los términos.
CPV_DEL_PRODUCTO = {
    "79417000": "consultoría de seguridad",
    "80510000": "formación especializada",
    "80500000": "servicios de formación",
}

MESES_RENOVACION = 6

# Por encima de esto no es un contrato, es un continente: sistemas dinámicos de
# adquisición y acuerdos marco de los que solo se gana un lote suelto. Medido sobre la
# base real: el mayor de los expedientes vivos son 2.646 M€ de un sistema dinámico de
# Racionalización y Centralización, el 86% de todo el dinero abierto de Madrid. Con él
# dentro del gráfico, diecisiete comunidades pintan una barra de un píxel y el reparto
# territorial deja de decir nada. Se dejan fuera de las barras y se enseñan con nombre
# —y con el total de su comunidad—, que es lo mismo que hace el bloque de importes con
# los cinco mayores: el outlier se ve, no se esconde.
IMPORTE_MAXIMO_COMPARABLE = 50_000_000

# Días entre la publicación y el cierre del plazo. Los cortes salen de la propia base:
# la mediana son 20 días y la mitad de los expedientes caen entre 15 y 31, así que un
# corte en 10 y otro en 20 son los que separan «no me da tiempo» de «me da».
TRAMOS_PLAZO = (10, 20, 30, 45)
MINIMO_EXPEDIENTES_PLAZO = 50

# Un plazo de más de un año no es un plazo de presentación: son anuncios previos con la
# fecha del contrato futuro, o erratas de la fuente. Medido: 11 de 1.876.
PLAZO_MAXIMO_CREIBLE = 400

# Cuántas filas se pintan en los dos bloques de nombres propios. Ocho órganos caben en
# una tarjeta sin que haya que hacer scroll dentro de ella.
TOP_ORGANOS = 8
TOP_PROCEDIMIENTOS = 7
TOP_ADJUDICATARIOS = 10

# La fuente catalana publica el procedimiento en catalán, así que sin esto «Obert» y
# «Abierto» salen como dos barras distintas de lo que es el mismo procedimiento. La clave
# va en minúsculas porque es como se compara; el valor es lo que se pinta.
PROCEDIMIENTOS_EN_CASTELLANO = {
    "obert": "Abierto",
    "obert simplificat": "Abierto simplificado",
    "obert simplificat abreujat": "Abierto simplificado",
    "restringit": "Restringido",
    "negociat sense publicitat": "Negociado sin publicidad",
    "negociat amb publicitat": "Negociado con publicidad",
    "contracte menor": "Contrato menor",
    "normes internes": "Normas internas",
    "altres": "Otros",
}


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


def _rango(desde: str | None, hasta: str | None) -> tuple[str, list]:
    """El HAVING que acota por el mes de PRIMERA publicación del expediente.

    Va en HAVING y no en WHERE porque el mes del expediente es un agregado: un
    expediente «sale» cuando aparece su primer anuncio, no cuando se publica su
    adjudicación. Y de paso fija la semántica del filtro temporal de la pestaña:
    «expedientes que aparecieron por primera vez dentro del rango».

    Acepta también días, 'AAAA-MM-DD', para la comparación con el año anterior: «lo que
    va de año» tiene que medirse contra la misma ventana de días, no contra el año entero.
    """
    trozos, params = [], []
    for valor, operador in ((desde, ">="), (hasta, "<=")):
        if valor:
            trozos.append(f"{'dia' if len(valor) == 10 else 'mes'} {operador} ?")
            params.append(valor)
    return (" HAVING " + " AND ".join(trozos)) if trozos else "", params


def _expedientes(ambito: "Ambito | None", desde: str | None, hasta: str | None,
                 columnas: str = "") -> tuple[str, list]:
    """Un expediente por fila, con su mes, su importe y su puntuación.

    El importe del expediente es el MAYOR de sus anuncios, no el del anuncio más reciente
    que muestra la bandeja. Comparadas las dos opciones sobre los 483 expedientes con más
    de un anuncio, el último anuncio falla en la dirección peligrosa: en un acuerdo marco
    de ocho lotes que va de 195.000 € a 61,2 M€ dejaría pintados 195.000 y el comercial
    no lo abre. El MAX falla en la dirección segura —enseña el total cuando el hueco real
    es un lote— y entonces sí lo abre. El coste de esa decisión es que el euro de este
    bloque no coincide con el de la tarjeta, y por eso la métrica se etiqueta «el mayor
    importe publicado del expediente». Por lo mismo, el desglose de un tramo (ver
    `radar/desglose.py`) pone ese importe al lado de cada tarjeta: sin él, una tarjeta de
    195.000 € dentro del tramo «más de un millón» parecería un error.
    """
    entrada, params = _entrada_expedientes(ambito)
    having, p_rango = _rango(desde, hasta)
    extra = f", {columnas}" if columnas else ""
    sql = (
        f"SELECT {_GRUPO} AS g,"
        " MIN(substr(l.fecha_publicacion, 1, 7)) AS mes,"
        " MIN(substr(l.fecha_publicacion, 1, 10)) AS dia,"
        " MAX(COALESCE(l.importe_adjudicacion, l.importe_referencia)) AS imp,"
        " MAX(mm.punt) AS punt"
        f"{extra}"
        f"{entrada} GROUP BY g{having}"
    )
    return sql, params + p_rango


def _solo_en_rango(ambito: "Ambito | None", desde: str | None,
                   hasta: str | None) -> tuple[str, list]:
    """Acota una consulta por FILAS a los expedientes que están en el rango temporal.

    Los bloques que necesitan dos columnas del mismo anuncio (la baja) o una tabla
    distinta (el ciclo) no pueden agrupar por expediente y filtrar por el `MIN` a la vez,
    así que preguntan por los grupos que sí están dentro. Cuando no hay rango no se añade
    nada: el filtro más barato es el que no se escribe.
    """
    if not desde and not hasta:
        return "", []
    base, params = _expedientes(ambito, desde, hasta)
    return f" AND {_GRUPO} IN (SELECT g FROM ({base}))", params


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


def _percentil(valores: list, p: int) -> float | None:
    """El percentil `p` de una lista ya ordenada, por el método más simple que hay.

    Sin interpolación a propósito: con dos mil valores la diferencia es de céntimos y un
    percentil interpolado invita a leer precisión que el dato no tiene.
    """
    if not valores:
        return None
    i = min(len(valores) - 1, max(0, int(round(p / 100 * (len(valores) - 1)))))
    return float(valores[i])


def _tramos(valores: list, cortes: tuple) -> list[dict]:
    """Reparte una lista ordenada en tramos. Es una PARTICIÓN: ni pierde ni duplica.

    En un solo recorrido y no con una consulta por tramo, que es la lección de las
    ventanas de Vencimientos (19,2 s -> 0,04 s con cuatro consultas en una).
    """
    salida = [{"desde": 0 if i == 0 else cortes[i - 1],
               "hasta": corte, "expedientes": 0}
              for i, corte in enumerate(cortes)]
    salida.append({"desde": cortes[-1], "hasta": None, "expedientes": 0})
    for v in valores:
        salida[_tramo_de(v, cortes)]["expedientes"] += 1
    return salida


def _tramo_de(v, cortes: tuple) -> int:
    """En qué tramo de `_tramos` cae `v`: el primero cuyo límite superior lo supera, o el
    último, que no tiene límite. Es la regla que comparten la columna y su desglose
    (`radar/desglose.py`): si cada uno repartiera a su manera, pulsar una columna de 12
    podría enseñar 11."""
    for i, corte in enumerate(cortes):
        if v < corte:
            return i
    return len(cortes)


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


def _corte_de_datos(con) -> str | None:
    """Hasta qué día llegan los datos: la publicación más reciente de TODA la base.

    De toda la base y no de lo que casa con los perfiles, que es lo que hacía antes: el 7
    de noviembre, con la base al día, el calendario decía «oct en curso, datos hasta el 14
    oct», porque lo último que había casado era del 14. Eso no es cuánto mes falta por
    descargar sino cuánto hace que no sale nada de lo tuyo, y dos meses que mezclan las
    dos cosas no se pueden comparar. Lo descargado llega hasta donde llega para todos los
    ámbitos a la vez.

    Lo que viene con fecha de más allá de mañana se ignora: sería una errata de la fuente,
    y una sola bastaría para dar por «en curso» un mes que no ha empezado. Entra por el
    índice de `fecha_publicacion`, así que no cuesta nada.
    """
    return con.execute(
        "SELECT MAX(fecha_publicacion) FROM licitaciones"
        " WHERE fecha_publicacion <= date('now', '+1 day')").fetchone()[0]


def _filas_calendario(con, ambito, desde, hasta) -> list:
    """Cada expediente con el mes de su primera publicación: lo que cuenta el calendario y
    lo que enseña el desglose de una de sus columnas."""
    base, params = _expedientes(ambito, desde, hasta)
    return con.execute(
        f"SELECT g, mes FROM ({base}) WHERE mes IS NOT NULL", params).fetchall()


def _bloque_calendario(con, ambito, desde, hasta) -> dict:
    """En qué meses sale el trabajo. El bloque más sólido de la pestaña.

    Medido sobre la base real: diciembre publica 2,4 veces más que agosto (97,5 contra 41
    expedientes de media). Eso es lo que decide cuándo hay que estar preparado, y sale
    del mes de PRIMERA publicación del expediente, no del último anuncio.

    El corte de cobertura sale de `_corte_de_datos` y NO de `date('now')`: si el usuario no
    ingesta durante una semana, el número de días con datos baja solo y la pestaña lo
    confiesa sin que nadie tenga que programarlo.
    """
    cuenta: dict = {}
    for f in _filas_calendario(con, ambito, desde, hasta):
        cuenta[f["mes"]] = cuenta.get(f["mes"], 0) + 1
    meses = [{"mes": m, "expedientes": n} for m, n in sorted(cuenta.items())]
    corte = _corte_de_datos(con)

    por_anio: dict = {}
    for m in meses:
        por_anio.setdefault(m["mes"][:4], {})[m["mes"][5:7]] = m["expedientes"]

    # Un año cuenta para la media solo si están sus doce meses Y no es el año en curso:
    # promediar un diciembre a medias hundiría justo el mes más fuerte.
    anio_en_curso = corte[:4] if corte else None
    completos = sorted(a for a, ms in por_anio.items()
                       if len(ms) == 12 and a != anio_en_curso)
    media = [
        {"mes": f"{i:02d}",
         "media": round(sum(por_anio[a].get(f"{i:02d}", 0) for a in completos)
                        / len(completos), 1)}
        for i in range(1, 13)
    ] if completos else []

    dias_del_mes = dias_con_datos = None
    if corte:
        anio, mes = int(corte[:4]), int(corte[5:7])
        primero = date(anio, mes, 1)
        siguiente = date(anio + 1, 1, 1) if mes == 12 else date(anio, mes + 1, 1)
        dias_del_mes = (siguiente - primero).days
        dias_con_datos = int(corte[8:10])

    return {
        "meses": meses,
        "media_por_mes": media,
        "anios_completos": completos,
        "anio_en_curso": anio_en_curso,
        "mes_en_curso": corte[:7] if corte else None,
        "corte": corte,
        "dias_con_datos": dias_con_datos,
        "dias_del_mes": dias_del_mes,
        "suficiente": len(meses) >= MINIMO_MESES_CALENDARIO,
        "minimo_meses": MINIMO_MESES_CALENDARIO,
    }


def _filas_importes(con, ambito, desde, hasta) -> list:
    """Cada expediente con importe y su mayor importe publicado, de menor a mayor."""
    base, params = _expedientes(ambito, desde, hasta)
    return con.execute(
        f"SELECT g, imp FROM ({base}) WHERE imp IS NOT NULL ORDER BY imp", params).fetchall()


def _bloque_importes(con, ambito, desde, hasta) -> dict:
    """De qué tamaño son estas operaciones de verdad.

    Mediana y tramos, nunca media ni suma: la media son 4.052.863 € contra una mediana de
    169.288 —veinticuatro veces— porque cinco contratos son el 52,4% del total. Y de esos
    cinco, tres son el mismo acuerdo marco repetido en dos fuentes, que es por lo que
    tampoco hay ninguna cifra de dinero agregada en toda la pestaña.

    Los cinco mayores se devuelven CON NOMBRE. Una nota que diga «cuidado, hay outliers»
    no sirve de nada; una lista donde se ve que el 3.º, el 4.º y el 5.º son el mismo
    contrato enseña a desconfiar de las sumas para siempre.
    """
    base, params = _expedientes(ambito, desde, hasta)
    valores = [f["imp"] for f in _filas_importes(con, ambito, desde, hasta)]
    total = con.execute(f"SELECT COUNT(*) FROM ({base})", params).fetchone()[0]

    # Los cinco mayores, a nivel de anuncio y quedándose el primero de cada expediente:
    # así el que se enseña es exactamente el anuncio del que sale el importe del bloque.
    # El LIMIT holgado es el colchón para los expedientes con varios anuncios.
    entrada, p_entrada = _entrada_expedientes(ambito)
    filtro, p_rango = _solo_en_rango(ambito, desde, hasta)
    vistos, mayores = set(), []
    for f in con.execute(
        f"SELECT {_GRUPO} AS g, l.id, l.organo, l.objeto, l.fuente,"
        " COALESCE(l.importe_adjudicacion, l.importe_referencia) AS imp"
        f"{entrada}{filtro}"
        " AND COALESCE(l.importe_adjudicacion, l.importe_referencia) IS NOT NULL"
        " ORDER BY imp DESC, l.id LIMIT 60", p_entrada + p_rango
    ):
        if f["g"] in vistos:
            continue
        vistos.add(f["g"])
        mayores.append({k: f[k] for k in ("id", "organo", "objeto", "fuente", "imp")})
        if len(mayores) == 5:
            break

    return {
        "expedientes": total,
        "con_importe": len(valores),
        "sin_importe": total - len(valores),
        "mediana": _mediana(valores),
        "p25": _percentil(valores, 25),
        "p75": _percentil(valores, 75),
        "tramos": _tramos(valores, TRAMOS_IMPORTE),
        "mayores": mayores,
    }


def _bloque_baja(con, ambito, desde, hasta) -> dict:
    """Cuánto por debajo del presupuesto se están cerrando estos contratos.

    Se compara contra `importe_sin_iva` —el presupuesto base de licitación— y NO contra
    `importe_referencia`, que es una propiedad calculada que prefiere el valor estimado
    (ver `model.Licitacion.importe_referencia`). El valor estimado incluye prórrogas y
    modificaciones: su p90 es 2,65 veces el presupuesto base, así que compararlo con la
    adjudicación inventa bajas. Medido: daba una baja mediana del 30,0% donde la real es
    del 15,0%, y un comercial que fuera con ese 30% en la cabeza perdería margen.

    Los dos importes salen SIEMPRE del mismo anuncio. Cruzar el presupuesto de uno con la
    adjudicación de otro es la fábrica de bajas del 90%.

    Y casi la mitad de la muestra no sirve, así que se dice: 346 expedientes repiten el
    presupuesto como precio de adjudicación —la fuente no publicó la cifra— y 262 comparan
    escalas distintas (un lote contra el total, una anualidad contra tres años). Los de
    varios lotes sin el detalle de cada uno se apartan antes (ver `_par_de_baja`).
    """
    filas, por_lotes = _filas_baja_y_descartes(con, ambito, desde, hasta)
    bajas, repetido, escalas, sobrecoste = _clasificar_bajas(
        (f["pres"], f["adj"]) for f in filas)

    def pct(v):
        # Un decimal: la baja se lee «un 14%», no «un 13,884186928780824%».
        return round(v, 1) if v is not None else None

    return {
        "con_ambos_importes": len(filas) + por_lotes,
        "comparables": len(bajas),
        "mediana": pct(_mediana(bajas)),
        "p25": pct(_percentil(bajas, 25)),
        "p75": pct(_percentil(bajas, 75)),
        "tramos": _tramos(bajas, TRAMOS_BAJA),
        "excluidos": [
            {"motivo": "la fuente repitió el presupuesto como precio",
             "expedientes": repetido},
            {"motivo": f"escalas no comparables (baja mayor del "
                       f"{BAJA_MAXIMA_CREIBLE:.0f}%)", "expedientes": escalas},
            {"motivo": "varios lotes sin el importe de cada uno", "expedientes": por_lotes},
            {"motivo": "adjudicado por encima del presupuesto", "expedientes": sobrecoste},
        ],
        "suficiente": len(bajas) >= MINIMO_COMPARABLES_BAJA,
        "minimo_comparables": MINIMO_COMPARABLES_BAJA,
    }


def _filas_baja(con, ambito, desde, hasta) -> list:
    """Cada expediente con un par (presupuesto, adjudicación) comparable, los dos del MISMO
    anuncio: el de la adjudicación más reciente (ver `_bloque_baja`). Los de varios lotes
    sin el detalle de cada uno no están (ver `_par_de_baja`)."""
    return _filas_baja_y_descartes(con, ambito, desde, hasta)[0]


def _filas_baja_y_descartes(con, ambito, desde, hasta) -> tuple[list, int]:
    """`_filas_baja` y cuántos expedientes con los dos importes se han apartado por los
    lotes, que la Analítica enseña junto a los demás motivos."""
    entrada, params = _entrada_expedientes(ambito)
    filtro, p_rango = _solo_en_rango(ambito, desde, hasta)
    filas, por_lotes = [], 0
    for f in con.execute(
        "SELECT g, pres, adj, raw_lotes FROM ("
        f"  SELECT {_GRUPO} AS g, l.importe_sin_iva AS pres, l.importe_adjudicacion AS adj,"
        f"         {_RAW_SI_LOTES} AS raw_lotes,"
        f"         ROW_NUMBER() OVER (PARTITION BY {_GRUPO}"
        "                             ORDER BY l.fecha_adjudicacion DESC, l.id DESC) AS rn"
        f"  {entrada}{filtro}"
        "    AND l.importe_sin_iva > 0 AND l.importe_adjudicacion > 0"
        ") WHERE rn = 1", params + p_rango
    ):
        par = _par_de_baja(f["pres"], f["adj"], f["raw_lotes"])
        if par is None:
            por_lotes += 1
        else:
            filas.append({"g": f["g"], "pres": par[0], "adj": par[1]})
    return filas, por_lotes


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


def _baja_de(pres, adj) -> tuple:
    """La baja (%) de un par (presupuesto, adjudicación), o None y el motivo por el que no
    se cuenta: `repetido`, `sobrecoste` o `escalas`."""
    if adj == pres:
        return None, "repetido"
    baja = 100.0 * (pres - adj) / pres
    if baja < 0:
        return None, "sobrecoste"
    if baja > BAJA_MAXIMA_CREIBLE:
        return None, "escalas"
    return baja, None


def _clasificar_bajas(pares) -> tuple[list, int, int, int]:
    """Las bajas creíbles de unos pares (presupuesto, adjudicación), ordenadas, y cuántos
    se han apartado por cada motivo. Lo comparten la Analítica y las fichas, para que la
    baja de un organismo se mida igual que la del mercado."""
    apartados = {"repetido": 0, "escalas": 0, "sobrecoste": 0}
    bajas = []
    for pres, adj in pares:
        baja, motivo = _baja_de(pres, adj)
        if motivo:
            apartados[motivo] += 1
        else:
            bajas.append(baja)
    bajas.sort()
    return bajas, apartados["repetido"], apartados["escalas"], apartados["sobrecoste"]


def _bloque_renovaciones(con, ambito) -> dict:
    """Cuántos contratos se acaban antes de que salga el pliego nuevo.

    Es el momento comercial bueno: cuando el contrato del incumbente se está acabando y
    todavía no hay pliego que discutir. Aquí solo va el RECUENTO —la lista ya existe en la
    pestaña Vencimientos, con su tarjeta y sus botones de ventana—: la Analítica dice
    cuánto hay, Vencimientos dice cuáles.

    Sin importe a propósito: es una suma, y las sumas de esta base arrastran un 10% de
    duplicados entre fuentes. Lo que cuenta aquí son puertas a las que llamar.

    Ignora el rango temporal de la pestaña, porque «vence en seis meses» es de AHORA:
    filtrarlo por «publicados en 2024» daría un número que no significa nada.
    """
    entrada, params = _entrada_expedientes(ambito)
    f = con.execute(
        "SELECT COUNT(*) AS expedientes, COUNT(inc) AS con_incumbente FROM ("
        f"  SELECT {_GRUPO} AS g, MAX(l.adjudicatario) AS inc"
        f"  {entrada} AND {EN_VENTANA}"
        "   GROUP BY g)", params + [f"+{MESES_RENOVACION} months"]
    ).fetchone()
    return {"expedientes": f["expedientes"], "con_incumbente": f["con_incumbente"],
            "meses": MESES_RENOVACION, "siempre_a_fecha_de_hoy": True,
            "por_mes": vencimientos_por_mes(con, ambito)}


def _bloque_ciclo(con, ambito, desde, hasta) -> dict:
    """Cuánto tarda una licitación en decidirse, para saber cuándo entra en el forecast.

    Se mide sobre `licitaciones_versiones.fecha_cambio` y NUNCA sobre `detectado_en`: las
    1,5 millones de versiones de esta base tienen todas la misma fecha, porque el
    histórico entró en una sola carga (está explicado en el esquema, `db.ESQUEMA`).

    Tampoco se mide restando las columnas de `licitaciones`: en PLACSP el anuncio de
    adjudicación es una fila propia con su propia `fecha_publicacion`, así que esa resta
    sale negativa en el 38% de los casos.

    La adjudicación tiene que ser una TRANSICIÓN (`estado_anterior IS NOT NULL`) y no
    cualquier versión adjudicada. La diferencia es enorme y medida: aceptando cualquiera,
    el 45,3% de los expedientes salía con cero o menos días, porque una ficha que nace ya
    adjudicada —el anuncio de adjudicación publicado como ficha propia— no recorrió nada y
    su primera versión lleva la fecha de la adjudicación. Exigiendo la transición se cae al
    0,1% (1 caso de 981) y la mediana queda en 78 días. Lo que se mide es un recorrido
    observado, no la resta de dos fichas que no se hablan.
    """
    filtro, p_rango = _solo_en_rango(ambito, desde, hasta)
    filas = _recorridos(con, ambito, filtro, p_rango)
    dias = sorted(f["dias"] for f in filas if f["dias"] is not None and f["dias"] > 0)
    return {
        "expedientes": len(dias),
        "descartados_sin_recorrido": len(filas) - len(dias),
        "mediana_dias": round(_mediana(dias)) if dias else None,
        "p25": round(_percentil(dias, 25)) if dias else None,
        "p75": round(_percentil(dias, 75)) if dias else None,
        "tramos": _tramos(dias, TRAMOS_CICLO),
        "suficiente": len(dias) >= MINIMO_EXPEDIENTES_CICLO,
        "minimo_expedientes": MINIMO_EXPEDIENTES_CICLO,
    }


def _recorridos(con, ambito, filtro: str = "", p_filtro: list | None = None) -> list:
    """Días de la publicación a la adjudicación de cada expediente, con las reglas de
    `_bloque_ciclo`. `filtro` acota por filas (un rango, un órgano). La usa también la
    ficha de organismo («Cómo compra»)."""
    entrada, params = _entrada_expedientes(
        ambito, joins=" JOIN licitaciones_versiones v ON v.licitacion_id = l.id")
    return con.execute(
        "SELECT g, CAST(julianday(substr(adj, 1, 10))"
        "          - julianday(substr(pub, 1, 10)) AS INTEGER) AS dias FROM ("
        f"  SELECT {_GRUPO} AS g,"
        "          MIN(CASE WHEN v.estado_anterior IS NULL THEN v.fecha_cambio END) AS pub,"
        "          MIN(CASE WHEN v.estado = 'adjudicada'"
        "                    AND v.estado_anterior IS NOT NULL"
        "                   THEN v.fecha_cambio END) AS adj"
        f"  {entrada}{filtro} AND v.fecha_cambio IS NOT NULL"
        "   GROUP BY g"
        ") WHERE pub IS NOT NULL AND adj IS NOT NULL"
        " ORDER BY dias", params + (p_filtro or [])
    ).fetchall()


def _cpv_por_expediente(con, ambito, desde, hasta) -> list:
    """[(g, {códigos CPV de todos sus anuncios})], uno por expediente del rango."""
    base, params = _expedientes(ambito, desde, hasta,
                               columnas="GROUP_CONCAT(l.cpv, ' ') AS cpvs")
    return [(f["g"], {c for c in (f["cpvs"] or "").split() if c})
            for f in con.execute(f"SELECT g, cpvs FROM ({base})", params)]


def _divisiones_cpv(propios: set) -> set:
    return {c[:2] for c in propios}


def _codigos_cpv(propios: set) -> set:
    return {c.split("-")[0] for c in propios}


def _bloque_cpv(con, ambito, desde, hasta) -> dict:
    """En qué epígrafes cae esto, y cuáles son literalmente el producto.

    Es el único bloque que produce una acción sobre la configuración y no sobre un
    cliente: los tres CPV de `CPV_DEL_PRODUCTO` son los que merece la pena vigilar en los
    términos de búsqueda.

    Recuentos absolutos y NINGÚN porcentaje: un expediente tiene 2,05 códigos de media, así
    que los porcentajes sumarían más de 100 y no se pueden apilar en una tarta. El `set`
    por expediente es lo que evita contar tres veces el mismo código cuando el expediente
    tiene tres anuncios.
    """
    divisiones: dict = {}
    codigos: dict = {}
    con_cpv = total = 0
    for _, propios in _cpv_por_expediente(con, ambito, desde, hasta):
        total += 1
        if not propios:
            continue
        con_cpv += 1
        for division in _divisiones_cpv(propios):
            divisiones[division] = divisiones.get(division, 0) + 1
        for codigo in _codigos_cpv(propios):
            codigos[codigo] = codigos.get(codigo, 0) + 1

    return {
        "expedientes": total,
        "con_cpv": con_cpv,
        "sin_cpv": total - con_cpv,
        "divisiones": [
            {"division": d, "nombre": DIVISIONES_CPV.get(d, "otros"), "expedientes": n}
            for d, n in sorted(divisiones.items(), key=lambda x: -x[1])[:6]
        ],
        # Los tres códigos del producto solo tienen sentido mirando los perfiles: en
        # una temática del mercado no son «lo tuyo», y en la de redes saldrían a cero.
        "del_producto": [] if ambito and ambito.mercado else [
            {"codigo": c, "nombre": nombre, "expedientes": codigos.get(c, 0)}
            for c, nombre in CPV_DEL_PRODUCTO.items()
        ],
    }


def _bloque_cartera(con, ambito) -> dict:
    """Si esto es un pipeline o un archivo histórico. Va último, y es el que más importa.

    Un tablero que enseña 2.716 coincidencias y no dice que solo 45 tienen plazo abierto
    es un tablero que engaña. Que lo diga el propio producto es lo que compra credibilidad
    para los otros seis bloques.

    `con_plazo_abierto` usa exactamente las mismas dos condiciones que `_condiciones` con
    `solo_vivas` —estado vivo Y plazo sin vencer— para que cuadre al expediente con el
    contador «abiertas» de la cabecera. Si se separan, la pestaña y la bandeja empiezan a
    contar cosas distintas, que es el fallo que `_condiciones` existe para no repetir.

    Ignora el rango temporal: «con plazo abierto» es de ahora, no de 2024.
    """
    entrada, params = _entrada_expedientes(ambito)
    viva, p_viva = _condicion_viva()
    f = con.execute(
        "SELECT COUNT(*) AS expedientes,"
        "       COUNT(CASE WHEN punt > ? THEN 1 END) AS lista_corta,"
        "       COUNT(CASE WHEN punt > ? AND punt <= ? THEN 1 END) AS intermedios,"
        "       COUNT(CASE WHEN punt <= ? THEN 1 END) AS resto,"
        "       COUNT(CASE WHEN abierta = 1 THEN 1 END) AS con_plazo_abierto,"
        "       COUNT(CASE WHEN abierta = 0 THEN 1 END) AS sin_plazo_abierto,"
        "       COUNT(CASE WHEN consulta = 1 AND imp IS NULL THEN 1 END)"
        "           AS consultas_previas_sin_importe"
        "  FROM ("
        f"   SELECT {_GRUPO} AS g, MAX(mm.punt) AS punt,"
        "          MAX(COALESCE(l.importe_adjudicacion, l.importe_referencia)) AS imp,"
        f"         MAX(CASE WHEN {viva} THEN 1 ELSE 0 END) AS abierta,"
        "          MIN(CASE WHEN l.fuente = 'placsp:consultas_previas' THEN 1 ELSE 0 END)"
        "              AS consulta"
        f"  {entrada} GROUP BY g)",
        # El orden es el de APARICIÓN en el texto, no el lógico: las cuatro fronteras de
        # puntuación del SELECT de fuera, luego los estados vivos —que van dentro del
        # subquery, en la columna `abierta`— y al final el perfil, que entra con `entrada`.
        [PUNTUACION_LISTA_CORTA, PUNTUACION_INTERMEDIA, PUNTUACION_LISTA_CORTA,
         PUNTUACION_INTERMEDIA] + p_viva + params
    ).fetchone()

    # El estado del anuncio más reciente de cada expediente, el mismo criterio que la
    # tarjeta de la bandeja: si se contaran todos los anuncios, un expediente adjudicado
    # aparecería también como publicado.
    estados = [
        {"estado": e["estado"], "expedientes": e["expedientes"]}
        for e in con.execute(
            "SELECT estado, COUNT(*) AS expedientes FROM ("
            "  SELECT l.estado AS estado,"
            f"        ROW_NUMBER() OVER (PARTITION BY {_GRUPO}"
            f"                            ORDER BY l.estado = '{ESTADO_PREVIO}',"
            "                                     l.fecha_publicacion DESC, l.id DESC) AS rn"
            f"  {entrada}"
            ") WHERE rn = 1 GROUP BY estado ORDER BY expedientes DESC", params)
    ]

    datos = {k: f[k] for k in f.keys()}
    datos["estados"] = estados
    # Los tramos de la barra, sumados aquí y no en la interfaz, con el mismo reparto que
    # el filtro `fase` de la bandeja: si cada lado agrupara por su cuenta, pulsar un
    # tramo podría dar otro número.
    fases = {clave: 0 for clave in FASES_CARTERA}
    for e in estados:
        fases[fase_de(e["estado"])] += e["expedientes"]
    datos["fases"] = [{"clave": c, "expedientes": n} for c, n in fases.items()]
    datos["puntuacion_lista_corta"] = PUNTUACION_LISTA_CORTA
    datos["siempre_a_fecha_de_hoy"] = True
    # La frase sale del dato y no escrita a mano: el día que el usuario ingeste a diario
    # durante meses, «esto es un archivo» dejará de ser verdad y tiene que dejar de decirse.
    abiertas = datos["con_plazo_abierto"]
    total = datos["expedientes"] or 1
    datos["es_archivo_historico"] = abiertas / total < 0.05
    return datos


def _reparto_por_comunidad(filas: list, campo: str) -> dict:
    """Reparte una lista de expedientes por comunidad, apartando los macro-contratos.

    Devuelve las dos lecturas a la vez, y a propósito: las barras con los contratos
    comparables, y al pie el total CON los grandes dentro. Dar solo lo primero escondería
    que en los expedientes vivos el 96% del dinero está en cuatro operaciones; dar solo
    lo segundo pintaría un gráfico de una sola barra. Las dos cifras juntas son el dato.
    """
    con_comunidad = [f for f in filas if f["ccaa"]]
    dentro = [f for f in con_comunidad if f[campo] <= IMPORTE_MAXIMO_COMPARABLE]
    fuera = [f for f in con_comunidad if f[campo] > IMPORTE_MAXIMO_COMPARABLE]

    por: dict = {}
    for f in dentro:
        d = por.setdefault(f["ccaa"], {"importe": 0.0, "expedientes": 0})
        d["importe"] += f[campo]
        d["expedientes"] += 1

    # El total de verdad de cada comunidad afectada, macro-contratos incluidos. Va en la
    # tabla de excluidos porque es la cifra que cambia la lectura del gráfico: Madrid
    # pasa de 70,6 M€ en la barra a 3.070,1 M€ reales.
    total_real = {c: v["importe"] for c, v in por.items()}
    for f in fuera:
        total_real[f["ccaa"]] = total_real.get(f["ccaa"], 0.0) + f[campo]

    # El recuento va aparte y SIN umbral. Un recuento no lo distorsiona un contrato
    # grande, así que apartarlo solo escondería licitaciones que existen y a las que se
    # puede ir. Es la diferencia que hace que Madrid diga 14 aquí y 12 en las barras de
    # dinero, y por eso el bloque de número lo explica al pie en lugar de disimularlo.
    cuantos: dict = {}
    for f in con_comunidad:
        cuantos[f["ccaa"]] = cuantos.get(f["ccaa"], 0) + 1

    en_barras = sum(v["importe"] for v in por.values())
    excluido = sum(f[campo] for f in fuera)
    return {
        "recuento": [
            {"ccaa": c, "expedientes": n}
            for c, n in sorted(cuantos.items(), key=lambda x: (-x[1], x[0]))
        ],
        "expedientes_contados": len(con_comunidad),
        "comunidades": [
            {"ccaa": c, "importe": v["importe"], "expedientes": v["expedientes"]}
            for c, v in sorted(por.items(), key=lambda x: -x[1]["importe"])
        ],
        "expedientes": len(dentro),
        "sin_comunidad": len(filas) - len(con_comunidad),
        "excluidos": [
            {"id": f["id"], "ccaa": f["ccaa"], "organo": f["organo"], "objeto": f["objeto"],
             "importe": f[campo], "total_de_su_comunidad": total_real[f["ccaa"]]}
            for f in sorted(fuera, key=lambda x: -x[campo])
        ],
        "importe_maximo": IMPORTE_MAXIMO_COMPARABLE,
        "importe_en_barras": en_barras,
        "importe_excluido": excluido,
        "importe_con_excluidos": en_barras + excluido,
    }


def _bloque_comunidades(con, ambito, desde, hasta) -> dict:
    """Dónde se adjudica el dinero, y dónde hay dinero vivo ahora mismo.

    Es el ÚNICO sitio de la pestaña donde se suman importes, y hace falta explicar por
    qué no contradice a los otros bloques. La suma del mercado sería un número inventado
    porque `clave_grupo` no cruza fuentes: 126 expedientes están repetidos entre PLACSP y
    TED. Pero TED no publica región —no expone ningún campo de territorio usable—, así
    que de cada pareja duplicada la copia de TED cae en «sin comunidad» y no en el total
    de ninguna comunidad. El reparto territorial es, justamente, el único corte de esta
    base que se puede sumar sin contar dos veces lo mismo.

    Lo que sí rompía el gráfico eran los macro-contratos, y de eso se encarga
    `_reparto_por_comunidad` con `IMPORTE_MAXIMO_COMPARABLE`.

    **El importe se agrega en dos niveles, y esto no es un capricho.** Las fuentes no
    publican igual: PLACSP emite una fila por licitación y Cataluña una fila POR LOTE
    (`catalunya.py`, `id_externo = f"{interno}#{lote}"`). Con un `MAX` a secas, de un
    contrato catalán de ocho lotes se cuenta el lote mayor y se tiran los otros siete.
    Medido: Cataluña es la ÚNICA comunidad donde `MAX` y suma difieren —51,9 M€ contra
    61,7 M€, un 19%— y por eso salía cuarta cuando por actividad es la segunda. Pero
    sumar en bruto tampoco vale: hay 59 pares (expediente, lote) con más de un anuncio,
    que son republicaciones del mismo lote, y sumarlas daría 76,7 M€. Así que `MAX`
    dentro de cada lote —mata la republicación— y `SUMA` entre lotes —recompone el
    contrato—. Las demás comunidades no se mueven ni un céntimo.

    Una sola consulta para las dos vistas, y el reparto en Python, como todo lo demás
    aquí. El rango temporal se aplica en Python y no con un HAVING porque las dos vistas
    no lo quieren igual: las adjudicaciones son historia y se acotan, y las activas son
    de hoy —un pliego abierto publicado en 2024 sigue abierto hoy— y lo ignoran, igual
    que la cartera y las renovaciones.
    """
    adjudicadas, activas = _filas_comunidades(con, ambito, desde, hasta)
    datos = {
        "adjudicadas": _reparto_por_comunidad(adjudicadas, "adj"),
        "activas": _reparto_por_comunidad(activas, "pres"),
    }
    datos["activas"]["siempre_a_fecha_de_hoy"] = True
    return datos


def _filas_comunidades(con, ambito, desde, hasta) -> tuple[list, list]:
    """Los expedientes de los dos repartos territoriales: los adjudicados del rango y los
    que tienen dinero en juego hoy. Las reglas están en `_bloque_comunidades`; aquí van
    aparte para que el desglose de una baldosa enseñe exactamente estas filas."""
    entrada, params = _entrada_expedientes(ambito)
    viva, p_viva = _condicion_viva()
    # El orden de los parámetros es el de APARICIÓN en el texto: `viva` va en el SELECT,
    # que se escribe antes del FROM donde entra el perfil. La misma trampa que ya
    # documenta `_bloque_cartera`.
    por_lote = (
        f"SELECT {_GRUPO} AS g, COALESCE(l.lote_num, '') AS lote,"
        " MIN(substr(l.fecha_publicacion, 1, 7)) AS mes,"
        " MAX(l.ccaa) AS ccaa,"
        " MAX(l.importe_adjudicacion) AS adj,"
        " MAX(l.importe_referencia) AS pres,"
        " MAX(l.organo) AS organo,"
        " MAX(l.objeto) AS objeto,"
        " MAX(l.id) AS id,"
        f" MAX(CASE WHEN {viva} THEN 1 ELSE 0 END) AS abierta,"
        " MAX(CASE WHEN l.importe_adjudicacion IS NOT NULL THEN 1 ELSE 0 END) AS adjudicada"
        f"{entrada} GROUP BY g, lote"
    )
    filas = list(con.execute(
        "SELECT g, MIN(mes) AS mes, MAX(ccaa) AS ccaa,"
        " SUM(adj) AS adj, SUM(pres) AS pres,"
        " MAX(organo) AS organo, MAX(objeto) AS objeto, MAX(id) AS id,"
        " MAX(abierta) AS abierta, MAX(adjudicada) AS adjudicada"
        f" FROM ({por_lote}) GROUP BY g",
        p_viva + params,
    ))

    def en_rango(f) -> bool:
        """Lo mismo que el HAVING de `_rango`, incluido que un mes NULL no pasa el filtro."""
        if f["mes"] is None:
            return not desde and not hasta
        if desde and f["mes"] < desde:
            return False
        if hasta and f["mes"] > hasta:
            return False
        return True

    adjudicadas = [f for f in filas
                   if f["adjudicada"] and f["adj"] is not None and en_rango(f)]
    # «No adjudicada» además de «en plazo»: la fuente a veces deja el estado en vivo
    # después de publicar la adjudicación, y ese dinero ya no está en juego.
    activas = [f for f in filas
               if f["abierta"] and not f["adjudicada"] and f["pres"] is not None]
    return adjudicadas, activas


def _bloque_plazo(con, ambito, desde, hasta) -> dict:
    """Cuántos días hay desde que sale el anuncio hasta que se cierra el plazo.

    No es lo mismo que el ciclo: aquél mide cuándo se DECIDE —para el forecast— y éste
    mide cuánto tiempo hay para ESCRIBIR la oferta, que es lo que decide si un expediente
    se puede pelear o ya nació perdido. Medido: la mediana son 20 días.

    Las dos fechas salen del MISMO anuncio, el primero del expediente, por el mismo
    motivo que en la baja: cruzar la publicación de uno con el plazo de otro fabrica
    plazos que nadie tuvo. Aun así quedan 159 expedientes con el plazo antes de la
    publicación —anuncios que repiten un plazo ya vencido— y se cuentan aparte en vez de
    colarlos como ceros, que hundirían la mediana.
    """
    filas = _filas_plazo(con, ambito, desde, hasta)
    dias, ya_vencido, disparatado, ilegible = _clasificar_plazos(
        (f["pub"], f["lim"]) for f in filas)

    excluidos = [
        {"motivo": "el plazo ya estaba vencido al publicarse", "expedientes": ya_vencido},
        {"motivo": f"más de {PLAZO_MAXIMO_CREIBLE} días (anuncios previos)",
         "expedientes": disparatado},
    ]
    if ilegible:
        excluidos.append({"motivo": "fecha ilegible", "expedientes": ilegible})

    return {
        "con_ambas_fechas": len(filas),
        "expedientes": len(dias),
        "mediana_dias": round(_mediana(dias)) if dias else None,
        "p25": round(_percentil(dias, 25)) if dias else None,
        "p75": round(_percentil(dias, 75)) if dias else None,
        "tramos": _tramos(dias, TRAMOS_PLAZO),
        "excluidos": excluidos,
        "suficiente": len(dias) >= MINIMO_EXPEDIENTES_PLAZO,
        "minimo_expedientes": MINIMO_EXPEDIENTES_PLAZO,
    }


def _nombre_procedimiento(crudo: str | None) -> str | None:
    """El procedimiento como se pinta: en castellano, o None si la fuente no lo publica."""
    crudo = (crudo or "").strip()
    if not crudo:
        return None
    return PROCEDIMIENTOS_EN_CASTELLANO.get(crudo.lower(), crudo)


def _procedimientos_por_expediente(con, ambito, desde, hasta) -> list:
    """[(g, procedimiento en castellano o None)], uno por expediente del rango."""
    base, params = _expedientes(ambito, desde, hasta,
                                columnas="MAX(l.procedimiento) AS proc")
    return [(f["g"], _nombre_procedimiento(f["proc"]))
            for f in con.execute(f"SELECT g, proc FROM ({base})", params)]


def _orden_procedimientos(cuenta: dict) -> list:
    """De más a menos expedientes; a igualdad, por nombre. Fija qué cae en «el resto»."""
    return sorted(cuenta.items(), key=lambda x: (-x[1], x[0]))


def _bloque_procedimiento(con, ambito, desde, hasta) -> dict:
    """Por qué puerta se entra: abierto, simplificado, restringido o por invitación.

    Importa porque no todas se pueden pelear igual. En un negociado sin publicidad no se
    puja: o te han invitado o no existes, y verlo contado es lo que dice cuánta parte de
    este mercado no se gana con una oferta sino antes.

    Los nombres se normalizan al castellano porque la fuente catalana publica en catalán
    y «Obert» y «Abierto» son el mismo procedimiento partido en dos barras.
    """
    cuenta: dict = {}
    total = sin_dato = 0
    for _, nombre in _procedimientos_por_expediente(con, ambito, desde, hasta):
        total += 1
        if not nombre:
            sin_dato += 1
            continue
        cuenta[nombre] = cuenta.get(nombre, 0) + 1

    orden = _orden_procedimientos(cuenta)
    procedimientos = [{"procedimiento": k, "expedientes": n}
                      for k, n in orden[:TOP_PROCEDIMIENTOS]]
    cola = orden[TOP_PROCEDIMIENTOS:]
    if cola:
        # «el resto» y no «otros»: «Otros» es un valor que la propia fuente publica, y
        # dos filas con el mismo nombre y distinto significado no las distingue nadie.
        procedimientos.append({"procedimiento": "el resto",
                               "expedientes": sum(n for _, n in cola)})

    return {
        "expedientes": total,
        "sin_dato": sin_dato,
        "distintos": len(cuenta),
        "procedimientos": procedimientos,
    }


def _filas_plazo(con, ambito, desde, hasta) -> list:
    """Cada expediente con la publicación y la fecha límite de su PRIMER anuncio."""
    entrada, params = _entrada_expedientes(ambito)
    filtro, p_rango = _solo_en_rango(ambito, desde, hasta)
    return con.execute(
        "SELECT g, pub, lim FROM ("
        f"  SELECT {_GRUPO} AS g, l.fecha_publicacion AS pub,"
        "          l.fecha_limite_presentacion AS lim,"
        f"        ROW_NUMBER() OVER (PARTITION BY {_GRUPO}"
        "                            ORDER BY l.fecha_publicacion ASC, l.id ASC) AS rn"
        f"  {entrada}{filtro}"
        ") WHERE rn = 1 AND pub IS NOT NULL AND lim IS NOT NULL",
        params + p_rango,
    ).fetchall()


def _plazo_de(pub: str, lim: str) -> tuple:
    """Los días para presentar entre una publicación y su fecha límite, o None y el motivo
    por el que no se cuentan: `ilegible`, `ya_vencido` o `disparatado`."""
    try:
        d = (date.fromisoformat(lim[:10]) - date.fromisoformat(pub[:10])).days
    except ValueError:
        return None, "ilegible"
    if d < 0:
        return None, "ya_vencido"
    if d > PLAZO_MAXIMO_CREIBLE:
        return None, "disparatado"
    return d, None


def _clasificar_plazos(pares) -> tuple[list, int, int, int]:
    """Los días para presentar de unos pares (publicación, fecha límite) del primer
    anuncio de cada expediente, ordenados, y los apartados. Compartida con las fichas."""
    dias: list = []
    apartados = {"ya_vencido": 0, "disparatado": 0, "ilegible": 0}
    for pub, lim in pares:
        d, motivo = _plazo_de(pub, lim)
        if motivo:
            apartados[motivo] += 1
        else:
            dias.append(d)
    dias.sort()
    return dias, apartados["ya_vencido"], apartados["disparatado"], apartados["ilegible"]


def _bloque_organos(con, ambito, desde, hasta) -> dict:
    """Quién compra esto de verdad, y cuáles repiten.

    Se agrupa por NOMBRE y no por `nif_organo`, aunque el NIF parezca lo correcto: 947
    expedientes no traen NIF, así que agrupar por ahí perdería más de lo que junta (865
    nombres distintos frente a 622 NIF, con un tercio de la base fuera).

    El nombre es el del órgano que firma, no el del organismo, así que la misma agencia
    puede salir tres veces con tres firmantes. No se fusiona a mano: inventar una regla
    de nombres parecidos junta cosas que no son la misma, y la pestaña lo advierte en vez
    de arreglarlo por su cuenta.
    """
    base, params = _expedientes(ambito, desde, hasta, columnas="MAX(l.organo) AS organo")
    cuenta: dict = {}
    total = sin_organo = 0
    for f in con.execute(f"SELECT organo FROM ({base})", params):
        total += 1
        nombre = (f["organo"] or "").strip()
        if not nombre:
            sin_organo += 1
            continue
        cuenta[nombre] = cuenta.get(nombre, 0) + 1

    orden = sorted(cuenta.items(), key=lambda x: (-x[1], x[0]))
    return {
        "expedientes": total,
        "sin_organo": sin_organo,
        "distintos": len(cuenta),
        "organos": [{"organo": k, "expedientes": n} for k, n in orden[:TOP_ORGANOS]],
    }


def _bloque_adjudicatarios(con, ambito, desde, hasta) -> dict:
    """Quién gana: las empresas que más expedientes se llevan en este ámbito.

    Es el mismo ranking que la pestaña Adjudicatarios, con dos diferencias que lo hacen
    encajar en la Analítica: respeta el rango temporal —por el mes de primera
    publicación, como el resto de bloques— y cuenta EXPEDIENTES, no anuncios, igual que
    los demás. Un acuerdo marco de ocho lotes ganados por la misma empresa es un
    expediente, y su importe es el mayor publicado, no la suma de los ocho anuncios.

    La agrupación de razones sociales es la de `_ranking_empresas`, compartida con la
    pestaña: si no, «S2 Grupo» saldría con una cifra aquí y otra allí.
    """
    entrada, params = _entrada_expedientes(ambito)
    filtro, p_rango = _solo_en_rango(ambito, desde, hasta)
    filas = con.execute(
        f"SELECT {_GRUPO} AS g, l.adjudicatario, l.nif_adjudicatario,"
        " COALESCE(l.importe_adjudicacion, l.importe_referencia) AS importe, l.organo"
        f"{entrada}{filtro} AND l.adjudicatario IS NOT NULL",
        params + p_rango,
    ).fetchall()
    ranking, distintas = _ranking_empresas(filas, TOP_ADJUDICATARIOS)
    return {
        "expedientes_adjudicados": len({f["g"] for f in filas}),
        "empresas": [
            {"empresa": e["empresa"], "expedientes": e["contratos"],
             "importe": e["importe"], "organos": e["organos"]}
            for e in ranking
        ],
        "distintas": distintas,
    }


# --- Cuota de mercado, estacionalidad, consultas previas y año anterior ------------

# La cuota se cuenta desde aquí: es lo que cubre el histórico de la carga inicial.
CUOTA_DESDE = 2024
CUOTA_EMPRESAS = 5
ESTACIONALIDAD_ORGANOS = 10
FUENTE_CONSULTAS = "placsp:consultas_previas"
TRAMOS_CONSULTA = (30, 90, 180, 365)
CONSULTAS_ABIERTAS = 10

# La expresión del índice `idx_lic_nif_exp`. Tiene que ser literalmente la misma para
# que SQLite lo use.
EXPEDIENTE_NORMALIZADO = "lower(replace({t}.expediente, ' ', ''))"


def _filas_cuota(con, ambito) -> tuple[list, list]:
    """Los años de la cuota y, de cada expediente adjudicado en ellos, su ganador (el de
    la adjudicación más reciente) ya normalizado en `clave`. Los que no tienen una razón
    social reconocible se quedan fuera, igual en la columna que en su desglose."""
    entrada, params = _entrada_expedientes(ambito)
    crudas = con.execute(
        "SELECT g, id, adjudicatario, imp, anio, fecha FROM ("
        f"  SELECT {_GRUPO} AS g, l.id, l.adjudicatario,"
        "          COALESCE(l.importe_adjudicacion, l.importe_referencia) AS imp,"
        "          substr(COALESCE(l.fecha_adjudicacion, l.fecha_publicacion), 1, 4) AS anio,"
        "          COALESCE(l.fecha_adjudicacion, l.fecha_publicacion) AS fecha,"
        f"         ROW_NUMBER() OVER (PARTITION BY {_GRUPO}"
        "             ORDER BY l.fecha_adjudicacion DESC, l.id DESC) AS rn"
        f"  {entrada} AND l.adjudicatario IS NOT NULL"
        ") WHERE rn = 1", params,
    ).fetchall()
    anios = [str(a) for a in range(CUOTA_DESDE, date.today().year + 1)]
    validos = set(anios)
    claves: dict = {}
    filas = []
    for f in crudas:
        if f["anio"] not in validos:
            continue
        # Con varias ganadoras, el expediente cuenta para cada una y el importe se reparte
        # a partes iguales (ver `empresas_en` y `_ranking_empresas`).
        partes = empresas_en(f["adjudicatario"])
        for nombre in partes:
            if nombre not in claves:
                claves[nombre] = normalizar_empresa(nombre)
            clave = claves[nombre]
            if clave:
                filas.append({**dict(f), "adjudicatario": nombre, "clave": clave,
                              "imp": (f["imp"] or 0) / len(partes)})
    return anios, filas


def _primeras_cuota(filas: list) -> tuple[list, dict]:
    """Las CUOTA_EMPRESAS que más ganan en todos los años juntos, y el total de cada una."""
    total_por: dict = {}
    for f in filas:
        total_por[f["clave"]] = total_por.get(f["clave"], 0) + 1
    return sorted(total_por, key=lambda k: (-total_por[k], k))[:CUOTA_EMPRESAS], total_por


def _bloque_cuota(con, ambito) -> dict:
    """Quién se reparte el mercado, año a año: las cinco empresas que más expedientes
    ganan y el resto, en columnas al 100 %.

    Las cinco son las del TOTAL de esos años, no las de cada uno, para que una empresa no
    cambie de color ni desaparezca de un año al siguiente: el color va con la empresa y
    no con su puesto. El ganador de cada expediente es el de su adjudicación más
    reciente, y el año, el de esa adjudicación (o el de la primera publicación si la
    fuente no la fecha). No depende del rango de la pestaña: una cuota de tres meses no
    dice nada.
    """
    hoy = date.today()
    anios, filas = _filas_cuota(con, ambito)
    nombres: dict = {}
    celdas: dict = {}
    por_anio = {a: 0 for a in anios}
    for f in filas:
        clave = f["clave"]
        nombres.setdefault(clave, set()).add(f["adjudicatario"])
        c = celdas.setdefault((clave, f["anio"]), {"expedientes": 0, "importe": 0.0})
        c["expedientes"] += 1
        c["importe"] += f["imp"] or 0
        por_anio[f["anio"]] += 1

    primeras, total_por = _primeras_cuota(filas)

    def serie(clave):
        datos = []
        for a in anios:
            c = celdas.get((clave, a), {"expedientes": 0, "importe": 0.0})
            datos.append({"anio": a, **c,
                          "cuota": round(100 * c["expedientes"] / por_anio[a], 1)
                          if por_anio[a] else None})
        return datos

    empresas = []
    for clave in primeras:
        datos = serie(clave)
        cuotas = [d["cuota"] for d in datos[-2:]]
        empresas.append({
            "empresa": max(nombres[clave], key=len),
            "por_anio": datos,
            # Puntos entre los dos últimos años: «crece» o «se cae» de un vistazo.
            "variacion": round(cuotas[1] - cuotas[0], 1)
                         if len(cuotas) == 2 and None not in cuotas else None,
        })
    otros = []
    for i, a in enumerate(anios):
        n = por_anio[a] - sum(e["por_anio"][i]["expedientes"] for e in empresas)
        otros.append({"anio": a, "expedientes": n,
                      "cuota": round(100 * n / por_anio[a], 1) if por_anio[a] else None})
    return {
        "anios": anios,
        "totales": [{"anio": a, "expedientes": por_anio[a]} for a in anios],
        "empresas": empresas,
        "otros": otros,
        "empresas_distintas": len(total_por),
        "anio_en_curso": str(hoy.year),
        "siempre_desde": CUOTA_DESDE,
        "suficiente": sum(por_anio.values()) >= MINIMO_EXPEDIENTES_CICLO,
        "minimo_expedientes": MINIMO_EXPEDIENTES_CICLO,
    }


def _organos_por_expediente(con, ambito, desde, hasta) -> list:
    """[(g, órgano sin espacios a los lados, mes de primera publicación)]."""
    base, params = _expedientes(ambito, desde, hasta, columnas="MAX(l.organo) AS organo")
    return [(f["g"], (f["organo"] or "").strip(), f["mes"])
            for f in con.execute(f"SELECT g, organo, mes FROM ({base})", params)]


def _bloque_estacionalidad(con, ambito, desde, hasta) -> dict:
    """En qué meses publica cada uno de los organismos que más compran.

    El calendario de la pestaña dice cuándo sale el trabajo en general; esto dice cuándo
    hay que llamar a cada uno. Por mes de primera publicación del expediente, sumando los
    años del rango, y con el nombre exacto del órgano, como «Quién compra».
    """
    meses: dict = {}
    for _, nombre, mes in _organos_por_expediente(con, ambito, desde, hasta):
        if not nombre or not mes:
            continue
        meses.setdefault(nombre, [0] * 12)[int(mes[5:7]) - 1] += 1
    primeros = sorted(meses.items(), key=lambda x: (-sum(x[1]), x[0]))[:ESTACIONALIDAD_ORGANOS]
    return {
        "organos": [{"organo": o, "total": sum(m), "meses": m} for o, m in primeros],
        "maximo": max((max(m) for _, m in primeros), default=0),
        "distintos": len(meses),
    }


def _consultas_enlazadas(con) -> list:
    """Cada consulta previa con NIF y expediente, y cuándo salió su licitación, si salió.
    Las reglas del enlace están en `_bloque_consultas`. Necesita `db.INDICE_CONSULTAS`."""
    expediente_c = EXPEDIENTE_NORMALIZADO.format(t="c")
    expediente_l = EXPEDIENTE_NORMALIZADO.format(t="l")
    return con.execute(
        f"""SELECT c.id, substr(c.fecha_publicacion, 1, 10) AS pub,
                   MIN(substr(l.fecha_publicacion, 1, 10)) AS licitada
              FROM licitaciones c
              LEFT JOIN licitaciones l
                ON l.nif_organo = c.nif_organo AND {expediente_l} = {expediente_c}
               AND l.fuente != ? AND l.fecha_publicacion > c.fecha_publicacion
             WHERE c.fuente = ? AND c.nif_organo IS NOT NULL AND c.expediente IS NOT NULL
             GROUP BY c.id""",
        (FUENTE_CONSULTAS, FUENTE_CONSULTAS),
    ).fetchall()


def _dias_de_consultas(filas) -> list:
    """[(id de la consulta, días hasta su licitación)] de las enlazadas con días > 0."""
    salida = []
    for f in filas:
        if not f["licitada"] or not f["pub"]:
            continue
        try:
            d = (date.fromisoformat(f["licitada"]) - date.fromisoformat(f["pub"])).days
        except ValueError:
            continue
        if d > 0:
            salida.append((f["id"], d))
    return salida


def _bloque_consultas(con, ambito) -> dict:
    """Cuánto tarda una consulta preliminar de mercado en convertirse en pliego.

    Es el aviso más temprano que hay: el órgano pregunta al mercado antes de escribir el
    pliego. Solo se enlaza lo SEGURO: mismo NIF de órgano y mismo número de expediente,
    sin mayúsculas ni espacios, con la licitación publicada después. Muchas consultas
    cambian de número al licitarse —«CSIC CONSULTA 316» no es el expediente del pliego—,
    así que lo enlazado es un «al menos», y se dice.

    El tiempo se mide sobre TODO el mercado y todo el histórico: en un nicho apenas hay
    casos, y lo que se quiere saber es cuánto margen da una consulta en general. Lo que sí
    es del ámbito es la lista de consultas abiertas que todavía no tienen pliego.

    Sin su índice el cruce tarda minutos, así que no se intenta: el índice lo crea la
    próxima búsqueda (ver `db.INDICES_DIFERIDOS`) y hasta entonces el bloque lo dice.
    """
    if not db.hay_indice(con, db.INDICE_CONSULTAS):
        return {"preparando": True}
    filas = _consultas_enlazadas(con)
    total = con.execute("SELECT COUNT(*) FROM licitaciones WHERE fuente = ?",
                        (FUENTE_CONSULTAS,)).fetchone()[0]
    enlazadas = {f["id"] for f in filas if f["licitada"]}
    dias = sorted(d for _, d in _dias_de_consultas(filas))

    # Las del ámbito que siguen abiertas y no tienen pliego todavía. Una consulta sin fecha
    # de cierre cuenta como abierta DIAS_ABIERTA_SIN_PLAZO, que ya va en `_condicion_viva`.
    viva, p_viva = _condicion_viva()
    entrada, p_entrada = _entrada_expedientes(ambito)
    abiertas = [
        f for f in con.execute(
            f"SELECT l.id, {_GRUPO} AS g, l.fecha_publicacion, l.fecha_limite_presentacion"
            f"{entrada} AND l.fuente = ? AND {viva}",
            [*p_entrada, FUENTE_CONSULTAS, *p_viva])
        if f["id"] not in enlazadas
    ]
    abiertas.sort(key=lambda f: (f["fecha_publicacion"] or ""), reverse=True)
    del_ambito = con.execute(
        f"SELECT COUNT(DISTINCT l.id){entrada} AND l.fuente = ?",
        [*p_entrada, FUENTE_CONSULTAS]).fetchone()[0]
    return {
        "consultas": total,
        "con_nif_y_expediente": len(filas),
        "enlazadas": len(enlazadas),
        "con_tiempo": len(dias),
        "mediana_dias": round(_mediana(dias)) if dias else None,
        "p25": round(_percentil(dias, 25)) if dias else None,
        "p75": round(_percentil(dias, 75)) if dias else None,
        "tramos": _tramos(dias, TRAMOS_CONSULTA),
        "del_ambito": del_ambito,
        "abiertas_total": len(abiertas),
        "abiertas": _tarjetas(con, [
            {"id": f["id"], "anuncios": 1, "primera_publicacion": f["fecha_publicacion"]}
            for f in abiertas[:CONSULTAS_ABIERTAS]]),
        "suficiente": len(dias) >= MINIMO_EXPEDIENTES_PLAZO,
        "minimo_expedientes": MINIMO_EXPEDIENTES_PLAZO,
        "siempre_todo_el_mercado": True,
    }


def _comparacion(con, ambito, hoy: date) -> dict:
    """Las cifras clave de lo que va de año, pero del año anterior y en la MISMA ventana
    de días: del 1 de enero al día de hoy de hace un año.

    Comparar enero-octubre contra el año entero haría que todo pareciera caer.
    """
    anterior = hoy.year - 1
    dia = min(hoy.day, 28) if hoy.month == 2 else hoy.day
    desde, hasta = f"{anterior}-01-01", f"{anterior}-{hoy.month:02d}-{dia:02d}"
    base, params = _expedientes(ambito, desde, hasta)
    expedientes = con.execute(f"SELECT COUNT(*) FROM ({base})", params).fetchone()[0]
    baja = _bloque_baja(con, ambito, desde, hasta)
    plazo = _bloque_plazo(con, ambito, desde, hasta)
    ciclo = _bloque_ciclo(con, ambito, desde, hasta)
    return {
        "anio": anterior,
        "desde": desde,
        "hasta": hasta,
        "expedientes": expedientes,
        "importe_mediano": _bloque_importes(con, ambito, desde, hasta)["mediana"],
        "baja_mediana": baja["mediana"] if baja["suficiente"] else None,
        "plazo_mediano": plazo["mediana_dias"] if plazo["suficiente"] else None,
        "ciclo_mediano": ciclo["mediana_dias"] if ciclo["suficiente"] else None,
    }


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
_MEMO_MAXIMO = 8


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


MINIMO_COMPETENCIA = 10


def _bloque_competencia(con, ambito, desde, hasta) -> dict:
    """Cuántas ofertas se presentan en este ámbito, si gana el precio más bajo y PYMEs.

    Sale de `TenderResult` de PLACSP (`num_ofertas`, `oferta_mas_baja`, `adjudicatario_pyme`).
    Por expediente, como el resto de la Analítica.
    """
    base, params = _expedientes(
        ambito, desde, hasta,
        columnas="MAX(l.num_ofertas) AS num_ofertas,"
                 " MIN(l.oferta_mas_baja) AS oferta_min,"
                 " MAX(l.importe_adjudicacion) AS imp_adj,"
                 " MAX(l.adjudicatario_pyme) AS pyme,"
                 " MAX(l.peso_precio) AS peso_precio,"
                 " MAX(l.peso_tecnico) AS peso_tecnico",
    )
    ofertas: list[int] = []
    oferta_unica = 0
    tramos = [
        {"etiqueta": "1 oferta", "min": 1, "max": 1, "expedientes": 0},
        {"etiqueta": "2–3", "min": 2, "max": 3, "expedientes": 0},
        {"etiqueta": "4–6", "min": 4, "max": 6, "expedientes": 0},
        {"etiqueta": "7 o más", "min": 7, "max": None, "expedientes": 0},
    ]
    pyme_ganadas = pyme_sabidas = 0
    gana_mas_barato = gana_tecnica = comparables_precio = 0
    pesos_precio: list[float] = []
    solo_precio = 0
    for f in con.execute(f"SELECT * FROM ({base})", params):
        n = f["num_ofertas"]
        if n is not None and n > 0:
            ofertas.append(int(n))
            if n == 1:
                oferta_unica += 1
                tramos[0]["expedientes"] += 1
            elif n <= 3:
                tramos[1]["expedientes"] += 1
            elif n <= 6:
                tramos[2]["expedientes"] += 1
            else:
                tramos[3]["expedientes"] += 1
        if f["pyme"] is not None:
            pyme_sabidas += 1
            if f["pyme"] == 1:
                pyme_ganadas += 1
        # Solo comparable si hubo al menos 2 ofertas y se conocen adjudicación y oferta mínima.
        if (n is not None and n >= 2
                and f["oferta_min"] is not None and f["oferta_min"] > 0
                and f["imp_adj"] is not None and f["imp_adj"] > 0):
            comparables_precio += 1
            # Margen del 1 % para tolerar redondeos / IVA / céntimos.
            if f["imp_adj"] <= f["oferta_min"] * 1.01:
                gana_mas_barato += 1
            else:
                gana_tecnica += 1
        if f["peso_precio"] is not None:
            pesos_precio.append(float(f["peso_precio"]))
            if f["peso_precio"] >= 95:
                solo_precio += 1

    ofertas.sort()
    pesos_precio.sort()
    return {
        "suficiente": len(ofertas) >= MINIMO_COMPETENCIA,
        "minimo": MINIMO_COMPETENCIA,
        "expedientes": len(ofertas),
        "mediana": _mediana_redondeada(ofertas, 1) if len(ofertas) >= MINIMO_COMPETENCIA else None,
        "p25": round(_percentil(ofertas, 25), 1) if len(ofertas) >= MINIMO_COMPETENCIA else None,
        "p75": round(_percentil(ofertas, 75), 1) if len(ofertas) >= MINIMO_COMPETENCIA else None,
        "oferta_unica": oferta_unica,
        "pct_oferta_unica": round(100 * oferta_unica / len(ofertas)) if ofertas else None,
        "tramos": tramos,
        "pyme_ganadas": pyme_ganadas,
        "pyme_sabidas": pyme_sabidas,
        "gana_mas_barato": gana_mas_barato,
        "gana_tecnica": gana_tecnica,
        "comparables_precio": comparables_precio,
        "peso_precio_mediano": _mediana_redondeada(pesos_precio, 1) if len(pesos_precio) >= MINIMO_COMPETENCIA else None,
        "solo_precio": solo_precio,
        "criterios_sabidos": len(pesos_precio),
    }


def _bloque_niveles_admin(con, ambito, desde, hasta) -> dict:
    """Reparto de expedientes por nivel de administración (AGE, CCAA, Local, Universidad…)."""
    base, params = _expedientes(ambito, desde, hasta, columnas="MAX(l.nivel_admin) AS nivel")
    cuenta: dict[str, int] = {}
    sin_nivel = 0
    for f in con.execute(f"SELECT nivel FROM ({base})", params):
        if not f["nivel"]:
            sin_nivel += 1
            continue
        cuenta[f["nivel"]] = cuenta.get(f["nivel"], 0) + 1
    orden = sorted(cuenta.items(), key=lambda x: (-x[1], x[0]))
    return {
        "con_nivel": sum(cuenta.values()),
        "sin_nivel": sin_nivel,
        "niveles": [{"nivel": k, "expedientes": v} for k, v in orden],
    }


def analitica(con: sqlite3.Connection, *, perfil: str | None = None,
              categoria: str | None = None,
              desde: str | None = None, hasta: str | None = None) -> dict:
    """Qué patrones tiene este mercado: cuándo publica, a cuánto cierra, contra quién.

    Es la pestaña que contesta a las preguntas que no son «qué hay hoy»: en qué meses hay
    que estar preparado, con qué precio se entra, cuánto tarda una licitación en decidirse
    y en qué epígrafes cae el producto. Sale del histórico, no del pipeline.

    Todo se cuenta por EXPEDIENTE (`clave_grupo`), como `contar()`: a nivel de anuncio los
    mismos datos salen un 19% más altos —2.716 expedientes contra 3.365 anuncios— y ese
    19% no es mercado, son republicaciones y adjudicaciones por lotes del mismo contrato.

    Cada bloque declara su propia cobertura (`con_importe`, `comparables`, `excluidos`,
    `sin_cpv`): los agujeros de esta base son muy distintos según la columna —el 20% de
    las adjudicaciones repite el presupuesto en lugar del precio— y un porcentaje sin
    denominador es peor que no dar el dato.

    `desde` y `hasta` son 'AAAA-MM' y acotan por el mes de PRIMERA publicación del
    expediente. Los bloques de renovaciones y de cartera los ignoran a propósito, porque
    hablan de hoy, y lo dicen con `siempre_a_fecha_de_hoy`.

    Con `categoria` se mira una temática del mercado entera (ver `Ambito`) en lugar de
    lo que traen los perfiles. Entonces no hay cartera: la cartera es tu triaje y tus
    puntuaciones, y de una temática no hay ni lo uno ni lo otro.
    """
    ambito = Ambito.de(perfil, categoria)
    hoy = date.today()
    # Con la fecha: la comparación con el año anterior es «hasta hoy», y mañana es otra.
    clave = (_firma_de_la_base(con), ambito, desde, hasta, hoy)
    if clave in _MEMO:
        return _MEMO[clave]

    entrada, p_entrada = _entrada_expedientes(ambito)
    filtro, p_rango = _solo_en_rango(ambito, desde, hasta)
    anuncios = con.execute(
        f"SELECT COUNT(*){entrada}{filtro}", p_entrada + p_rango).fetchone()[0]
    base, p_base = _expedientes(ambito, desde, hasta)
    expedientes = con.execute(f"SELECT COUNT(*) FROM ({base})", p_base).fetchone()[0]

    datos = {
        "generado_para": {
            "perfil": ambito.perfil, "categoria": ambito.categoria,
            "ambito": ambito.etiqueta, "mercado": ambito.mercado,
            "desde": desde, "hasta": hasta,
            "expedientes": expedientes, "anuncios": anuncios,
        },
        "calendario": _bloque_calendario(con, ambito, desde, hasta),
        "importes": _bloque_importes(con, ambito, desde, hasta),
        "baja": _bloque_baja(con, ambito, desde, hasta),
        "renovaciones": _bloque_renovaciones(con, ambito),
        "ciclo": _bloque_ciclo(con, ambito, desde, hasta),
        "cpv": _bloque_cpv(con, ambito, desde, hasta),
        "comunidades": _bloque_comunidades(con, ambito, desde, hasta),
        "plazo": _bloque_plazo(con, ambito, desde, hasta),
        "procedimiento": _bloque_procedimiento(con, ambito, desde, hasta),
        "organos": _bloque_organos(con, ambito, desde, hasta),
        "adjudicatarios": _bloque_adjudicatarios(con, ambito, desde, hasta),
        "cartera": None if ambito.mercado else _bloque_cartera(con, ambito),
        "cuota": _bloque_cuota(con, ambito),
        "estacionalidad": _bloque_estacionalidad(con, ambito, desde, hasta),
        "consultas": _bloque_consultas(con, ambito),
        "incumbentes": bloque_incumbentes(con, ambito, desde, hasta),
        "competencia": _bloque_competencia(con, ambito, desde, hasta),
        "niveles_admin": _bloque_niveles_admin(con, ambito, desde, hasta),
        # Solo con «lo que va de año», que es el único rango con un año anterior
        # comparable: «los últimos 24 meses» no tiene un «antes» de la misma forma.
        "comparacion": _comparacion(con, ambito, hoy)
                       if desde == f"{hoy.year}-01" and not hasta else None,
    }

    if len(_MEMO) >= _MEMO_MAXIMO:
        _MEMO.clear()
    _MEMO[clave] = datos
    return datos


# --- Fichas de organismo y de competidor ---------------------------------------------
#
# Lo que la Analítica cuenta del mercado entero, contado de UN órgano o de UNA empresa:
# a quién se le vende, contra quién se compite. Con las mismas reglas —por expediente, la
# baja de un solo anuncio, el plazo del primero— y el mismo ámbito, porque la ficha de un
# organismo que contradijera a la pestaña de al lado no serviría de nada.

# Cuánto hacia delante miran las renovaciones de una ficha. Más que los seis meses de la
# Analítica: de un solo órgano hay pocas, y lo útil es ver qué le cae este año y el que
# viene para preparar la visita.
MESES_RENOVACION_FICHA = 24
LIMITE_EXPEDIENTES_FICHA = 100
TOP_FICHA = 10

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


def _cifras_de(expedientes: list[dict]) -> dict:
    """Las cifras de cabecera de una ficha: las mismas de la Analítica, en pequeño."""
    importes = sorted(e["imp"] for e in expedientes if e["imp"] is not None)
    bajas = _clasificar_bajas(e["baja"] for e in expedientes if e["baja"])[0]
    plazos = _clasificar_plazos(e["plazo"] for e in expedientes if e["plazo"])[0]
    return {
        "expedientes": len(expedientes),
        "abiertos": sum(1 for e in expedientes if e["viva"]),
        "adjudicados": sum(1 for e in expedientes if e["adjudicados"]),
        "importe_mediano": _mediana_redondeada(importes),
        "baja_mediana": _mediana_redondeada(bajas, 1),
        "baja_comparables": len(bajas),
        "plazo_mediano": _mediana_redondeada(plazos),
        "plazo_expedientes": len(plazos),
    }


def _vencen(anuncios, meses: int = MESES_RENOVACION_FICHA) -> list[dict]:
    """Contratos adjudicados que terminan en los próximos `meses`, uno por expediente."""
    hoy = date.today()
    tope = date(hoy.year + (hoy.month - 1 + meses) // 12, (hoy.month - 1 + meses) % 12 + 1,
                min(hoy.day, 28))
    elegidos: dict = {}
    for f in anuncios:
        fin = _a_fecha(f["fecha_fin"])
        if not f["adjudicatario"] or fin is None or not (hoy <= fin < tope):
            continue
        previo = elegidos.get(f["g"])
        if previo is None or _clave_mejor_fin(f) > _clave_mejor_fin(previo):
            elegidos[f["g"]] = f
    return sorted(
        ({"id": f["id"], "objeto": f["objeto"], "organo": f["organo"],
          "adjudicatario": f["adjudicatario"], "importe": _importe(f),
          "fecha_fin": f["fecha_fin"], "fin_origen": f["fin_origen"], "fin_base": f["fin_base"],
          "duracion_meses": f["duracion_meses"],
          "dias_para_vencer": (_a_fecha(f["fecha_fin"]) - hoy).days}
         for f in elegidos.values()),
        key=lambda v: (v["fecha_fin"], v["id"]),
    )


def _tarjetas(con, expedientes: list[dict]) -> list[dict]:
    """Los expedientes con el formato de la bandeja, para pintarlos con la misma tarjeta.

    Se enseña el anuncio más reciente de cada uno, como en la bandeja.
    """
    if not expedientes:
        return []
    por_id = {e["id"]: e for e in expedientes}
    filas = []
    for tanda in db._por_tandas(list(por_id)):
        marcas = ", ".join("?" * len(tanda))
        filas += con.execute(
            f"""SELECT l.*, COALESCE(r.estado, 'nuevo') AS estado_revision,
                       r.asignado_a, r.notas, r.motivo_descarte,
                       (SELECT group_concat(DISTINCT m.perfil) FROM matches m
                         WHERE m.licitacion_id = l.id) AS perfil
                  FROM licitaciones l LEFT JOIN revisiones r ON r.licitacion_id = l.id
                 WHERE l.id IN ({marcas})""", tanda).fetchall()
    items = []
    for f in filas:
        d = dict(f)
        e = por_id[d["id"]]
        d["anuncios"] = e["anuncios"]
        d["primera_publicacion"] = e["primera_publicacion"]
        items.append(_preparar_item(d))
    orden = {e["id"]: i for i, e in enumerate(expedientes)}
    return enlaces.anotar(con, sorted(items, key=lambda d: orden[d["id"]]))


def _por_mes_del_anio(expedientes: list[dict]) -> list[dict]:
    """En qué meses del año publica: los doce, sumando los años que haya."""
    cuenta = [0] * 12
    for e in expedientes:
        if e["mes"]:
            cuenta[int(e["mes"][5:7]) - 1] += 1
    return [{"mes": i + 1, "expedientes": n} for i, n in enumerate(cuenta)]


def _normalizar_busqueda(texto: str | None) -> str:
    import unicodedata

    t = unicodedata.normalize("NFD", (texto or "").lower())
    return "".join(c for c in t if unicodedata.category(c) != "Mn").strip()


def organismos(con: sqlite3.Connection, *, ambito: Ambito | None = None,
               q: str | None = None, limite: int = 200) -> dict:
    """Los órganos que compran en este ámbito, de más a menos expedientes.

    La identidad es el nombre exacto, como en «Quién compra» de la Analítica, y por lo
    mismo que allí (ver `_bloque_organos`): sin NIF en 947 expedientes, juntar por NIF
    perdería más de lo que junta.
    """
    ambito = ambito or Ambito()

    def calcular():
        cuenta: dict = {}
        for e in _por_expediente(_anuncios_del_ambito(con, ambito)):
            nombre = (e["anuncios_filas"][0]["organo"] or "").strip()
            if not nombre:
                continue
            o = cuenta.setdefault(nombre, {"organo": nombre, "expedientes": 0,
                                           "abiertos": 0, "adjudicados": 0, "ultimo": None,
                                           "nivel_admin": None, "organo_padre": None})
            o["expedientes"] += 1
            o["abiertos"] += 1 if e["viva"] else 0
            o["adjudicados"] += 1 if e["adjudicados"] else 0
            if not o["nivel_admin"]:
                o["nivel_admin"] = next((f["nivel_admin"] for f in e["anuncios_filas"] if f["nivel_admin"]), None)
            if not o["organo_padre"]:
                o["organo_padre"] = next((f["organo_padre"] for f in e["anuncios_filas"] if f["organo_padre"]), None)
            if e["primera_publicacion"] and (o["ultimo"] or "") < e["primera_publicacion"]:
                o["ultimo"] = e["primera_publicacion"]
        return sorted(cuenta.values(), key=lambda o: (-o["expedientes"], o["organo"]))

    todos = _memo_fichas(con, ("organismos", ambito), calcular)
    buscado = _normalizar_busqueda(q)
    elegidos = [o for o in todos
                if not buscado or buscado in _normalizar_busqueda(o["organo"])]
    return {"total": len(elegidos), "distintos": len(todos), "items": elegidos[:limite],
            "ambito": ambito.etiqueta}


def _expedientes_de_organismo(con, nombre: str, ambito: Ambito) -> tuple[list, list]:
    """Los anuncios de un órgano en el ámbito y sus expedientes. Los comparten la ficha y
    el desglose de sus gráficos, así que una columna y su lista no pueden discrepar."""
    def calcular():
        anuncios = _anuncios_del_ambito(con, ambito, " AND l.organo = ?", (nombre,))
        return anuncios, _por_expediente(anuncios)

    return _memo_fichas(con, ("expedientes-organismo", nombre, ambito), calcular)


def _expedientes_de_competidor(con, clave: str, ambito: Ambito) -> tuple[list, list]:
    """Los anuncios que ha ganado una empresa (por razón social normalizada o mismo NIF)
    en el ámbito, y sus expedientes. Compartidos por la ficha y el desglose."""
    def calcular():
        claves: dict = {}
        todos = _anuncios_del_ambito(con, ambito, " AND l.adjudicatario IS NOT NULL")

        def es_nombre(nombre):
            if nombre not in claves:
                claves[nombre] = normalizar_empresa(nombre) == clave
            return claves[nombre]

        # Recogemos primero los NIFs conocidos de esta razón social para incluir también
        # variantes con distinto nombre pero mismo NIF/CIF.
        nifs_propios: set[str] = set()
        for f in todos:
            if not f["nif_adjudicatario"]:
                continue
            for nombre, nif in _emparejar_nifs(f["adjudicatario"], f["nif_adjudicatario"]):
                if nif and es_nombre(nombre):
                    nifs_propios.add(nif)

        def es_ella(f):
            pares = _emparejar_nifs(f["adjudicatario"], f["nif_adjudicatario"])
            return any(es_nombre(n) or (nif and nif in nifs_propios) for n, nif in pares)

        anuncios = [f for f in todos if es_ella(f)]
        return anuncios, _por_expediente(anuncios)

    return _memo_fichas(con, ("expedientes-competidor", clave, ambito), calcular)


def _adjudicacion_de(e: dict) -> tuple:
    """El anuncio con la adjudicación más reciente de un expediente ganado, y el año en el
    que cuenta: el de esa adjudicación o, si no se fechó, el de la primera publicación."""
    ultima = max(e["anuncios_filas"], key=lambda f: (f["fecha_adjudicacion"] or "", f["id"]))
    anio = (ultima["fecha_adjudicacion"] or e["primera_publicacion"] or "")[:4] or None
    return ultima, anio


def ficha_organismo(con: sqlite3.Connection, nombre: str, *,
                    ambito: Ambito | None = None) -> dict | None:
    """Todo lo que se sabe de un órgano en este ámbito. None si no tiene expedientes."""
    from . import bajas, relicitacion  # importan de aquí: a nivel de módulo, circular

    ambito = ambito or Ambito()

    def calcular():
        anuncios, expedientes = _expedientes_de_organismo(con, nombre, ambito)
        if not expedientes:
            return None
        recientes = sorted(expedientes, key=lambda e: (e["primera_publicacion"] or "", e["g"]),
                           reverse=True)
        ranking, distintas = _ranking_empresas(
            [{"g": f["g"], "adjudicatario": f["adjudicatario"],
              "nif_adjudicatario": f["nif_adjudicatario"],
              "importe": _importe(f), "organo": f["organo"]}
             for f in anuncios if f["adjudicatario"]],
            TOP_FICHA)
        anios = sorted({e["mes"][:4] for e in expedientes if e["mes"]})
        # Contacto y jerarquía del órgano (del anuncio más reciente que los traiga).
        recientes_anuncios = sorted(
            anuncios, key=lambda f: (f["fecha_publicacion"] or "", f["id"]), reverse=True
        )
        primero_con = lambda col: next((f[col] for f in recientes_anuncios if f[col]), None)  # noqa: E731
        contacto = {
            "telefono": primero_con("organo_telefono"),
            "email": primero_con("organo_email"),
            "web": primero_con("organo_web"),
            "perfil_url": primero_con("organo_perfil_url"),
            "dir3": primero_con("dir3"),
            "nivel_admin": primero_con("nivel_admin"),
            "organo_padre": primero_con("organo_padre"),
        }
        # Criterios y competencia de este organismo (por expediente).
        pesos_precio = sorted(
            p for p in (
                next((f["peso_precio"] for f in e["anuncios_filas"] if f["peso_precio"] is not None), None)
                for e in expedientes
            ) if p is not None
        )
        pesos_tecnico = sorted(
            p for p in (
                next((f["peso_tecnico"] for f in e["anuncios_filas"] if f["peso_tecnico"] is not None), None)
                for e in expedientes
            ) if p is not None
        )
        pesos_subj = sorted(
            p for p in (
                next((f["peso_subjetivo"] for f in e["anuncios_filas"] if f["peso_subjetivo"] is not None), None)
                for e in expedientes
            ) if p is not None
        )
        ofertas_org = sorted(
            n for n in (
                max((f["num_ofertas"] for f in e["anuncios_filas"] if f["num_ofertas"] and f["num_ofertas"] > 0), default=None)
                for e in expedientes
            ) if n is not None
        )
        gana_barato = gana_tecnica = comp_precio = 0
        for e in expedientes:
            n_of = max((f["num_ofertas"] for f in e["anuncios_filas"] if f["num_ofertas"]), default=0)
            omin = min((f["oferta_mas_baja"] for f in e["anuncios_filas"] if f["oferta_mas_baja"] and f["oferta_mas_baja"] > 0), default=None)
            iadj = max((f["importe_adjudicacion"] for f in e["anuncios_filas"] if f["importe_adjudicacion"] and f["importe_adjudicacion"] > 0), default=None)
            if n_of >= 2 and omin and iadj:
                comp_precio += 1
                if iadj <= omin * 1.01:
                    gana_barato += 1
                else:
                    gana_tecnica += 1

        return {
            "organo": nombre,
            "ambito": ambito.etiqueta,
            "nifs": sorted({f["nif_organo"] for f in anuncios if f["nif_organo"]}),
            "comunidades": sorted({f["ccaa"] for f in anuncios if f["ccaa"]}),
            "contacto": contacto,
            "criterios": {
                "sabidos": len(pesos_precio),
                "peso_precio_mediano": _mediana_redondeada(pesos_precio, 1) if len(pesos_precio) >= 3 else None,
                "peso_tecnico_mediano": _mediana_redondeada(pesos_tecnico, 1) if len(pesos_tecnico) >= 3 else None,
                "peso_subjetivo_mediano": _mediana_redondeada(pesos_subj, 1) if len(pesos_subj) >= 3 else None,
                "solo_precio": sum(1 for p in pesos_precio if p >= 95),
            },
            "competencia": {
                "sabidos": len(ofertas_org),
                "mediana_ofertas": _mediana_redondeada(ofertas_org, 1) if len(ofertas_org) >= 3 else None,
                "oferta_unica": sum(1 for n in ofertas_org if n == 1),
                "gana_mas_barato": gana_barato,
                "gana_tecnica": gana_tecnica,
                "comparables_precio": comp_precio,
            },
            "cifras": _cifras_de(expedientes),
            "meses": _por_mes_del_anio(expedientes),
            "desde": anios[0] if anios else None,
            "hasta": anios[-1] if anios else None,
            "adjudicatarios": {"empresas": ranking, "distintas": distintas},
            "vencen": _vencen(anuncios),
            "meses_vencen": MESES_RENOVACION_FICHA,
            "abiertos": _tarjetas(con, [e for e in recientes if e["viva"]]),
            "anteriores": _tarjetas(
                con, [e for e in recientes if not e["viva"]][:LIMITE_EXPEDIENTES_FICHA]),
            "anteriores_total": sum(1 for e in expedientes if not e["viva"]),
            "proveedor": _cambios_de_proveedor(_sucesiones(con, ambito), nombre),
            "como_compra": _como_compra(con, ambito, nombre, expedientes),
            # Por temática y con el mercado al lado. Siempre sobre toda la IT, sea cual
            # sea el ámbito: la baja de un organismo en ciberseguridad no depende de qué
            # perfiles tengas. Ver `radar/bajas.py`.
            "bajas": bajas.de_organismo(con, nombre),
            # Lo que suele licitar con un ritmo conocido y cuándo se espera lo siguiente.
            # De lo que casa con tus perfiles, como Vencimientos.
            "relicitaciones": relicitacion.de_organismo(con, nombre),
        }

    return _memo_fichas(con, ("organismo", nombre, ambito), calcular)


def ficha_competidor(con: sqlite3.Connection, empresa: str, *,
                     ambito: Ambito | None = None) -> dict | None:
    """Lo que ha ganado una empresa en este ámbito, juntando sus razones sociales.

    La identidad es `normalizar_empresa`, la del ranking de Adjudicatarios: «S2 Grupo»
    tiene que salir aquí con los mismos contratos que allí.
    """
    clave = normalizar_empresa(empresa)
    if not clave:
        return None
    ambito = ambito or Ambito()

    def calcular():
        anuncios, expedientes = _expedientes_de_competidor(con, clave, ambito)
        if not anuncios:
            return None
        variantes = sorted({f["adjudicatario"] for f in anuncios})
        nifs_emp = sorted({
            nif for f in anuncios if f["nif_adjudicatario"]
            for n, nif in _emparejar_nifs(f["adjudicatario"], f["nif_adjudicatario"])
            if nif and (normalizar_empresa(n) == clave or len(empresas_en(f["adjudicatario"])) == 1)
        })

        por_anio: dict = {}
        por_ccaa: dict = {}
        por_organo: dict = {}
        contratos = []
        for e in expedientes:
            ultima, anio = _adjudicacion_de(e)
            imp = e["imp"] or 0
            for destino, llave in ((por_anio, anio), (por_ccaa, ultima["ccaa"]),
                                   (por_organo, ultima["organo"])):
                if not llave:
                    continue
                d = destino.setdefault(llave, {"expedientes": 0, "importe": 0.0})
                d["expedientes"] += 1
                d["importe"] += imp
            contratos.append({
                "id": ultima["id"], "objeto": ultima["objeto"], "organo": ultima["organo"],
                "ccaa": ultima["ccaa"], "fecha_adjudicacion": ultima["fecha_adjudicacion"],
                "fecha_fin_prevista": ultima["fecha_fin_prevista"], "importe": e["imp"],
            })
        contratos.sort(key=lambda c: (c["fecha_adjudicacion"] or "", c["id"]), reverse=True)
        bajas = _clasificar_bajas(e["baja"] for e in expedientes if e["baja"])[0]

        def lista(d, nombre):
            return sorted(({nombre: k, **v} for k, v in d.items()),
                          key=lambda x: (-x["expedientes"], -x["importe"], x[nombre]))

        mercado = _mercado(con, ambito)
        organos = {(e["anuncios_filas"][0]["organo"] or "").strip() for e in expedientes}

        return {
            "empresa": max(variantes, key=len),
            "variantes": variantes,
            "nifs": nifs_emp,
            "ambito": ambito.etiqueta,
            "cifras": {
                "ganados": len(expedientes),
                "importe": sum(e["imp"] or 0 for e in expedientes),
                "baja_mediana": _mediana_redondeada(bajas, 1),
                "baja_comparables": len(bajas),
                "organismos": len(por_organo),
                "comunidades": len(por_ccaa),
            },
            "por_anio": sorted(({"anio": k, **v} for k, v in por_anio.items()),
                               key=lambda x: x["anio"]),
            "comunidades": lista(por_ccaa, "ccaa"),
            "organismos": lista(por_organo, "organo")[:TOP_FICHA],
            "vencen": _vencen(anuncios),
            "meses_vencen": MESES_RENOVACION_FICHA,
            "contratos": contratos[:LIMITE_EXPEDIENTES_FICHA],
            "contratos_total": len(contratos),
            "donde_te_gano": _donde_te_gano(con, clave, expedientes),
            "retencion": _retencion_de(_sucesiones(con, ambito), clave),
            "precio": {"empresa": _precio_y_tamano(expedientes), "mercado": mercado["precio"]},
            "rivales": _rivales_y_socios(mercado, clave, organos - {""}),
        }

    return _memo_fichas(con, ("competidor", clave, ambito), calcular)


# --- Quién repite: cada contrato y su renovación -------------------------------------
#
# Para saber si un órgano cambia de proveedor, si una empresa retiene a sus clientes o si
# se puede desbancar al incumbente, hace falta emparejar cada contrato con su renovación.
# La fuente no lo dice, así que se deduce: el MISMO órgano, publicado al menos
# DIAS_MINIMOS_SUCESION después, con un objeto PARECIDO —palabras en común, como las
# consultas previas (`enlaces.palabras`)— y, de los candidatos, el más parecido. Cada
# contrato y cada renovación se emparejan una sola vez.
#
# Medido sobre la base real con todos los perfiles: tomar «lo siguiente que publique el
# órgano» emparejaba un software con una formación (LANTIK) y daba que el incumbente
# repite el 33%; exigiendo objeto parecido quedan 53 parejas creíbles y repite el 58%.
# Son pocas, así que cada bloque dice sobre cuántas se calcula y la Analítica no da el
# porcentaje por debajo de MINIMO_SUCESIONES_ANALITICA.

DIAS_MINIMOS_SUCESION = 90
PARECIDO_MINIMO_SUCESION = 0.25
# Lo que sale en casi cualquier objeto y no dice qué se contrata. «España» y «servicios»
# son el principio de cada título de TED, y con ellos dos pliegos cualesquiera de TED se
# parecían.
_VACIAS_SUCESION = frozenset(
    "espana servicios servicio suministro suministros prestacion adquisicion lote lotes"
    .split())
MINIMO_SUCESIONES_ANALITICA = 10
TOP_SUCESIONES = 8
# En un órgano con muchos expedientes, las palabras que salen en más de la mitad de ellos
# son su vocabulario de siempre —«formación» en una escuela de formación— y no distinguen
# un contrato de otro. Se apagan, como hace el peso de las consultas previas. Además es lo
# que hace que «toda la IT» no tarde: con ellas, cada expediente de un ministerio se
# comparaba con todos los demás (22 s medidos).
ORGANO_GRANDE_SUCESION = 20


def _ganadores(e: dict, normalizadas: dict | None = None) -> dict:
    """Quién se llevó un expediente: {razón social normalizada: el nombre más largo}.

    Puede haber más de una: un expediente por lotes se adjudica a varias empresas.
    `normalizadas` memoriza `normalizar_empresa` por nombre: en toda la IT son decenas de
    miles de anuncios y unos pocos miles de nombres.
    """
    nombres: dict = {}
    for f in e["adjudicados"]:
        for nombre in empresas_en(f["adjudicatario"]):
            if normalizadas is None:
                clave = normalizar_empresa(nombre)
            else:
                if nombre not in normalizadas:
                    normalizadas[nombre] = normalizar_empresa(nombre)
                clave = normalizadas[nombre]
            if clave and len(nombre) > len(nombres.get(clave, "")):
                nombres[clave] = nombre
    return nombres


def _palabras_objeto(e: dict) -> set:
    from .enlaces import palabras

    return palabras(" ".join(f["objeto"] or "" for f in e["anuncios_filas"])) - _VACIAS_SUCESION


def _etiquetas_de(con, ambito: Ambito, expedientes: list[dict]) -> dict | None:
    """Con qué perfiles (o temáticas) casa cada expediente, para no tomar por renovación
    de un contrato de formación uno de correo del mismo órgano. Con un solo perfil o una
    sola temática no hace falta: todos comparten la suya."""
    if ambito.perfil or (ambito.categoria and ambito.categoria != categorias.TODA_LA_IT):
        return None
    tabla, campo = ("categorias", "categoria") if ambito.categoria else ("matches", "perfil")
    grupo_de = {f["id"]: e["g"] for e in expedientes for f in e["anuncios_filas"]}
    salida: dict = {}
    for tanda in db._por_tandas(list(grupo_de)):
        marcas = ", ".join("?" * len(tanda))
        for f in con.execute(
                f"SELECT licitacion_id, {campo} FROM {tabla}"
                f" WHERE licitacion_id IN ({marcas})", tanda):
            salida.setdefault(grupo_de[f[0]], set()).add(f[1])
    return salida


def _resumen_sucesion(e: dict, ganadores: dict) -> dict:
    ultimo = next(f for f in e["anuncios_filas"] if f["id"] == e["id"])
    return {
        "id": e["id"],
        # El expediente: lo que encadena una renovación con la siguiente (ver
        # `relicitacion.cadenas`), que `id` no puede porque es solo uno de sus anuncios.
        "g": e["g"],
        "objeto": ultimo["objeto"],
        "fecha": (e["primera_publicacion"] or "")[:10] or None,
        "empresas": [{"clave": c, "nombre": n} for c, n in sorted(ganadores.items())],
    }


def _sucesiones(con, ambito: Ambito | None = None) -> list[dict]:
    """Las parejas contrato → renovación del ámbito (ver arriba).

    `repite` es True si alguna empresa del contrato se lleva también la renovación, False
    si no, y None si la renovación aún no está adjudicada: entonces está en marcha, que
    para quien tiene el contrato es la noticia.
    """
    ambito = ambito or Ambito()

    def calcular():
        expedientes = _por_expediente(_anuncios_del_ambito(con, ambito))
        etiquetas = _etiquetas_de(con, ambito, expedientes)
        por_organo: dict = {}
        for e in expedientes:
            organo = (e["anuncios_filas"][0]["organo"] or "").strip()
            if organo and _a_fecha(e["primera_publicacion"]):
                por_organo.setdefault(organo, []).append(e)

        pares = []
        normalizadas: dict = {}
        for organo, lista in por_organo.items():
            if len(lista) < 2:
                continue
            lista.sort(key=lambda e: (e["primera_publicacion"], e["g"]))
            fechas = [_a_fecha(e["primera_publicacion"]) for e in lista]
            ganadores = [_ganadores(e, normalizadas) for e in lista]
            objetos = [_palabras_objeto(e) for e in lista]
            if len(lista) >= ORGANO_GRANDE_SUCESION:
                frecuencia: dict = {}
                for palabras in objetos:
                    for w in palabras:
                        frecuencia[w] = frecuencia.get(w, 0) + 1
                comunes = {w for w, n in frecuencia.items() if n > len(lista) / 2}
                objetos = [palabras - comunes for palabras in objetos]
            # Solo se comparan los que comparten alguna palabra: el índice da, para cada
            # expediente, cuántas comparte con cada uno de los posteriores.
            indice: dict = {}
            for j, palabras in enumerate(objetos):
                for w in palabras:
                    indice.setdefault(w, []).append(j)
            candidatos = []
            for i, previo in enumerate(lista):
                a = objetos[i]
                if not ganadores[i] or not a:
                    continue
                desde = fechas[i] + timedelta(days=DIAS_MINIMOS_SUCESION)
                comunes_con: dict = {}
                for w in a:
                    for j in indice[w]:
                        if j > i:
                            comunes_con[j] = comunes_con.get(j, 0) + 1
                for j, comunes_n in comunes_con.items():
                    if fechas[j] < desde:
                        continue
                    parecido = comunes_n / (len(a) + len(objetos[j]) - comunes_n)
                    if parecido < PARECIDO_MINIMO_SUCESION:
                        continue
                    siguiente = lista[j]
                    if etiquetas is not None and not (
                            etiquetas.get(previo["g"], set()) & etiquetas.get(siguiente["g"], set())):
                        continue
                    candidatos.append((-parecido, (fechas[j] - fechas[i]).days, i, j))
            # Los más parecidos primero, y a igualdad el más cercano en el tiempo.
            usados_previo: set = set()
            usados_siguiente: set = set()
            for menos_parecido, _, i, j in sorted(candidatos):
                if i in usados_previo or j in usados_siguiente:
                    continue
                usados_previo.add(i)
                usados_siguiente.add(j)
                antes, despues = ganadores[i], ganadores[j]
                pares.append({
                    "organo": organo,
                    "previo": _resumen_sucesion(lista[i], antes),
                    "siguiente": _resumen_sucesion(lista[j], despues),
                    "repite": bool(set(antes) & set(despues)) if despues else None,
                    "parecido": round(-menos_parecido, 2),
                })
        pares.sort(key=lambda p: (p["siguiente"]["fecha"] or "", p["organo"]), reverse=True)
        return pares

    return _memo_fichas(con, ("sucesiones", ambito), calcular)


def _claves(lado: dict) -> set:
    return {e["clave"] for e in lado["empresas"]}


def _retencion_de(pares: list[dict], clave: str) -> dict:
    """Para la ficha de competidor: los contratos suyos que se renovaron, si los retuvo,
    y los que ganó a otro."""
    suyos = [p for p in pares if clave in _claves(p["previo"])]
    resueltos = [p for p in suyos if p["repite"] is not None]
    return {
        "resueltos": len(resueltos),
        "retenidos": sum(1 for p in resueltos if clave in _claves(p["siguiente"])),
        "perdidos": [p for p in resueltos if clave not in _claves(p["siguiente"])],
        "ganados_a_otros": [p for p in pares if p["repite"] is not None
                            and clave in _claves(p["siguiente"])
                            and clave not in _claves(p["previo"])],
        "en_marcha": [p for p in suyos if p["repite"] is None],
    }


def _cambios_de_proveedor(pares: list[dict], organo: str) -> dict:
    """Para la ficha de organismo: sus renovaciones, cuántas repitieron y cuáles no."""
    suyos = [p for p in pares if p["organo"] == organo]
    resueltos = [p for p in suyos if p["repite"] is not None]
    return {
        "resueltos": len(resueltos),
        "repite": sum(1 for p in resueltos if p["repite"]),
        "parejas": resueltos,
        "en_marcha": [p for p in suyos if p["repite"] is None],
    }


def _sucesiones_en_rango(con, ambito: Ambito | None, desde: str | None,
                         hasta: str | None) -> list[dict]:
    """Las parejas cuya renovación se publicó dentro del rango (ver `bloque_incumbentes`)."""
    return [p for p in _sucesiones(con, ambito)
            if (not desde or (p["siguiente"]["fecha"] or "")[:7] >= desde)
            and (not hasta or (p["siguiente"]["fecha"] or "")[:7] <= hasta)]


def bloque_incumbentes(con, ambito: Ambito | None, desde: str | None,
                       hasta: str | None) -> dict:
    """¿Se puede desbancar al incumbente? Para la Analítica.

    El rango se aplica a la renovación (cuándo se publicó la segunda), que es cuando se
    decidió si el incumbente seguía.
    """
    pares = _sucesiones_en_rango(con, ambito, desde, hasta)
    resueltos = [p for p in pares if p["repite"] is not None]
    repite = sum(1 for p in resueltos if p["repite"])

    incumbentes: dict = {}
    for p in resueltos:
        for e in p["previo"]["empresas"]:
            d = incumbentes.setdefault(e["clave"], {"empresa": e["nombre"], "contratos": 0,
                                                    "retenidos": 0})
            d["contratos"] += 1
            d["retenidos"] += 1 if e["clave"] in _claves(p["siguiente"]) else 0
    organos: dict = {}
    for p in resueltos:
        d = organos.setdefault(p["organo"], {"organo": p["organo"], "renovaciones": 0,
                                              "cambios": 0})
        d["renovaciones"] += 1
        d["cambios"] += 0 if p["repite"] else 1
    return {
        "renovaciones": len(resueltos),
        "repite": repite,
        "en_marcha": sum(1 for p in pares if p["repite"] is None),
        "suficiente": len(resueltos) >= MINIMO_SUCESIONES_ANALITICA,
        "minimo": MINIMO_SUCESIONES_ANALITICA,
        "incumbentes": sorted(incumbentes.values(),
                              key=lambda d: (-d["contratos"], -d["retenidos"], d["empresa"])
                              )[:TOP_SUCESIONES],
        "organos_que_cambian": sorted(
            (d for d in organos.values() if d["cambios"]),
            key=lambda d: (-d["cambios"], -d["renovaciones"], d["organo"]))[:TOP_SUCESIONES],
        "ultimas": resueltos[:TOP_SUCESIONES],
    }


# --- Lo que va en las fichas además de lo de siempre ----------------------------------

def _procedimiento_de(e: dict) -> str | None:
    for f in e["anuncios_filas"]:
        nombre = _nombre_procedimiento(f["procedimiento"])
        if nombre:
            return nombre
    return None


def _reparto_procedimientos(expedientes: list[dict]) -> list[dict]:
    cuenta: dict = {}
    for e in expedientes:
        nombre = _procedimiento_de(e)
        if nombre:
            cuenta[nombre] = cuenta.get(nombre, 0) + 1
    total = sum(cuenta.values())
    return [{"procedimiento": k, "expedientes": n, "pct": round(100 * n / total)}
            for k, n in sorted(cuenta.items(), key=lambda x: (-x[1], x[0]))][:TOP_PROCEDIMIENTOS]


def _precio_y_tamano(expedientes: list[dict]) -> dict:
    """Importe mediano, baja mediana y por qué procedimiento, de unos expedientes ya
    adjudicados. Lo mismo para la empresa que para el mercado, para poder ponerlos al lado."""
    importes = sorted(e["imp"] for e in expedientes if e["imp"] is not None)
    bajas = _clasificar_bajas(e["baja"] for e in expedientes if e["baja"])[0]
    return {
        "expedientes": len(expedientes),
        "importe_mediano": _mediana_redondeada(importes),
        "importes": len(importes),
        "baja_mediana": _mediana_redondeada(bajas, 1),
        "baja_comparables": len(bajas),
        "procedimientos": _reparto_procedimientos(expedientes),
    }


def _mercado(con, ambito: Ambito) -> dict:
    """Lo que las fichas de competidor comparan con el mercado del mismo ámbito: el precio
    y el tamaño de lo adjudicado, y quién gana en cada órgano. Se calcula una vez por
    ámbito, no una por ficha."""
    def calcular():
        adjudicados = [e for e in _por_expediente(_anuncios_del_ambito(con, ambito))
                       if e["adjudicados"]]
        ganan: dict = {}
        nombres: dict = {}
        for e in adjudicados:
            organo = (e["anuncios_filas"][0]["organo"] or "").strip()
            for clave, nombre in _ganadores(e).items():
                ganan.setdefault(organo, {}).setdefault(clave, 0)
                ganan[organo][clave] += 1
                if len(nombre) > len(nombres.get(clave, "")):
                    nombres[clave] = nombre
        return {"precio": _precio_y_tamano(adjudicados), "ganan": ganan, "nombres": nombres}

    return _memo_fichas(con, ("mercado", ambito), calcular)


def _es_ute(nombre: str) -> bool:
    """Si la adjudicataria es una UTE. Sobre el nombre tal cual y no sobre la clave:
    `normalizar_empresa` quita «UTE» como quita «S.L.»."""
    import re

    texto = re.sub(r"[.,;:()\"'\-]", " ", _normalizar_busqueda(nombre))
    return bool(re.search(r"(^|\s)(ute|u\s+t\s+e|union temporal)(\s|$)", texto))


def _rivales_y_socios(mercado: dict, clave: str, organos: set) -> dict:
    """Quién más gana en los órganos donde gana ella, y en qué UTE aparece."""
    import re

    patron = re.compile(rf"(^|\s){re.escape(clave)}(\s|$)")
    rivales: dict = {}
    for organo in organos:
        for otra, n in mercado["ganan"].get(organo, {}).items():
            if otra == clave or patron.search(otra):
                continue
            d = rivales.setdefault(otra, {"empresa": mercado["nombres"][otra],
                                          "organismos": 0, "expedientes": 0})
            d["organismos"] += 1
            d["expedientes"] += n
    socios: dict = {}
    for organo_ganan in mercado["ganan"].values():
        for otra, n in organo_ganan.items():
            if otra != clave and patron.search(otra) and _es_ute(mercado["nombres"][otra]):
                d = socios.setdefault(otra, {"empresa": mercado["nombres"][otra], "expedientes": 0})
                d["expedientes"] += n
    return {
        "rivales": sorted(rivales.values(),
                          key=lambda d: (-d["organismos"], -d["expedientes"], d["empresa"])
                          )[:TOP_SUCESIONES],
        "socios": sorted(socios.values(), key=lambda d: (-d["expedientes"], d["empresa"])),
    }


def _donde_te_gano(con, clave: str, expedientes_suyos: list[dict]) -> dict:
    """Lo que has presentado y se llevó ella, y lo que descartaste por «incumbente atado»
    en órganos donde ella ya tenía un contrato de antes.

    No depende del ámbito: tu triaje es tuyo en todos. Lo de «incumbente atado» es una
    aproximación —que tuviera un contrato anterior en ese órgano no prueba que fuera el de
    ese pliego— y la pantalla lo dice.
    """
    filas = con.execute(
        f"""SELECT l.id, {_GRUPO} AS g, l.objeto, l.organo, l.adjudicatario,
                   l.fecha_publicacion, r.estado, r.motivo_descarte
              FROM revisiones r JOIN licitaciones l ON l.id = r.licitacion_id
             WHERE r.estado = 'presentada'
                OR (r.estado = 'descartado' AND r.motivo_descarte = 'incumbente atado')"""
    ).fetchall()
    grupos: dict = {}
    for f in filas:
        grupos.setdefault(f["g"], []).append(f)

    suyos_por_organo: dict = {}
    for e in expedientes_suyos:
        organo = (e["anuncios_filas"][0]["organo"] or "").strip()
        fecha = e["primera_publicacion"] or ""
        if organo and (organo not in suyos_por_organo or fecha < suyos_por_organo[organo]):
            suyos_por_organo[organo] = fecha

    presentadas = ganadas = 0
    le_gano, atado = [], []
    for anuncios in grupos.values():
        primero = min(anuncios, key=lambda f: (f["fecha_publicacion"] or "9999", f["id"]))
        ultimo = max(anuncios, key=lambda f: (f["fecha_publicacion"] or "", f["id"]))
        item = {"id": ultimo["id"], "objeto": ultimo["objeto"], "organo": ultimo["organo"],
                "fecha": (primero["fecha_publicacion"] or "")[:10] or None}
        if primero["estado"] == "presentada":
            claves = {normalizar_empresa(n) for f in anuncios
                      for n in empresas_en(f["adjudicatario"])}
            claves.discard(None)
            if claves:
                presentadas += 1
                if clave in claves:
                    ganadas += 1
                    le_gano.append(item)
        else:
            organo = (primero["organo"] or "").strip()
            desde = suyos_por_organo.get(organo)
            if desde is not None and desde < (primero["fecha_publicacion"] or ""):
                atado.append(item)
    orden = lambda i: (i["fecha"] or "", i["id"])  # noqa: E731
    return {
        "presentadas_adjudicadas": presentadas,
        "ganadas_por_ella": ganadas,
        "le_gano": sorted(le_gano, key=orden, reverse=True),
        "incumbente_atado": sorted(atado, key=orden, reverse=True),
    }


def _como_compra(con, ambito: Ambito, nombre: str, expedientes: list[dict]) -> dict:
    """Para la ficha de organismo: por qué procedimiento, cuánto duran sus contratos,
    cuánto tarda en adjudicar, si divide en lotes y sus consultas previas abiertas."""
    duraciones = sorted(
        d for d in (max((f["duracion_meses"] or 0 for f in e["anuncios_filas"]), default=0)
                    for e in expedientes) if d > 0)
    dias = sorted(f["dias"] for f in _recorridos(con, ambito, " AND l.organo = ?", [nombre])
                  if f["dias"] is not None and f["dias"] > 0)

    # Los lotes: PLACSP los lleva en `raw` y Cataluña publica una fila por lote. TED no lo
    # dice, así que se cuenta sobre los que sí lo podrían decir.
    ids = {f["id"]: e["g"] for e in expedientes for f in e["anuncios_filas"]
           if (f["fuente"] or "").startswith(("placsp:licitaciones", "placsp:agregadas",
                                              "catalunya"))}
    con_lotes: set = set()
    for tanda in db._por_tandas(list(ids)):
        marcas = ", ".join("?" * len(tanda))
        for f in con.execute(
                f"""SELECT id FROM licitaciones WHERE id IN ({marcas})
                     AND (lote_num IS NOT NULL
                          OR COALESCE(json_array_length(json_extract(raw, '$.lotes')), 0) > 1)""",
                tanda):
            con_lotes.add(ids[f[0]])
    sabidos = len(set(ids.values()))

    consultas = [e for e in expedientes if e["viva"] and any(
        f["fuente"] == "placsp:consultas_previas" for f in e["anuncios_filas"])]
    return {
        "procedimientos": _reparto_procedimientos(expedientes),
        "duracion_mediana": _mediana_redondeada(duraciones),
        "duraciones": len(duraciones),
        "dias_adjudicar": _mediana_redondeada(dias),
        "recorridos": len(dias),
        "con_lotes": len(con_lotes),
        "lotes_sabidos": sabidos,
        "consultas_abiertas": [
            {"id": e["id"], "objeto": next(f["objeto"] for f in e["anuncios_filas"]
                                           if f["id"] == e["id"]),
             "fecha": (e["primera_publicacion"] or "")[:10] or None}
            for e in sorted(consultas, key=lambda e: e["primera_publicacion"] or "", reverse=True)],
    }
