"""La cabecera de la aplicación: el resumen de la bandeja, qué cubre cada fuente y su
salud.
"""

from __future__ import annotations

import re
import sqlite3
from datetime import datetime

from .. import enlaces
from ._comun import _entrada_expedientes, _GRUPO, _marca_visita, ESTADOS_PROTEGIDOS
from ._bandeja import contar, sin_revisar_por_plazo
from ._siguiendo import _novedades, _siguiendo_en_plazo, _ultima_busqueda, _ultima_visita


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
