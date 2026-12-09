"""«Ha cambiado algo de lo que sigues»: plazo movido, documentos nuevos, rectificación o
anulación. Va en el mismo aviso al abrir la app que las adjudicaciones.

Hasta la 2.8.0 nada de esto se registraba: PLACSP reescribe la misma ficha con el plazo
nuevo y los pliegos corregidos, y la app solo guarda historial de estado, adjudicatario
e importes (`db.CAMPOS_HISTORIAL`). Una ampliación de plazo —justo lo que decide si da
tiempo a presentarse— pasaba sin que nadie lo viera.

Ni PLACSP ni TED publican un «esto es una rectificación» que se pueda leer de forma
fiable en lo que se descarga, así que se compara lo que importa con lo que había la
última vez que se enseñó, por expediente (`clave` = `clave_grupo`, o el id), como
`avisos_adjudicacion`:

- plazo: el fin de plazo del anuncio más reciente del expediente que lo publica, sin
  contar la consulta previa (su plazo es otro). Ampliado o adelantado.
- documentos: las URL de pliegos de todos sus anuncios; las nuevas.
- rectificaciones: anuncios de corrección de TED (`corr`) en el expediente.
- anulación: algún anuncio anulado o desistido.

Lo que se sigue desde antes no avisa de golpe: `preparar` apunta la foto actual de lo
que no tiene ninguna, cada vez que arranca el servidor (también recoge lo que se haya
seguido por otro camino). Y al empezar a seguir algo, `reconocer` apunta la foto de ese
momento: lo estás viendo.
"""

from __future__ import annotations

import json

from . import db
from .avisos_adjudicacion import _claves_seguidas, _donde
from .model import ESTADO_ANULADA, ESTADO_PREVIO


def _foto(con, clave: str) -> dict | None:
    """Lo que se compara del expediente, y la ficha que se enseña."""
    donde, params = _donde(clave)
    filas = con.execute(
        f"""SELECT id, objeto, organo, estado, estado_origen, fecha_limite_presentacion,
                   urls_pliegos, fecha_publicacion, fecha_actualizacion
              FROM licitaciones WHERE {donde}
             ORDER BY COALESCE(fecha_actualizacion, fecha_publicacion) DESC, id DESC""",
        params,
    ).fetchall()
    if not filas:
        return None
    plazo = next((f["fecha_limite_presentacion"] for f in filas
                  if f["fecha_limite_presentacion"] and f["estado"] != ESTADO_PREVIO), None)
    pliegos: list[str] = []
    for f in filas:
        try:
            urls = json.loads(f["urls_pliegos"] or "[]")
        except ValueError:
            urls = []
        pliegos += [u for u in urls if isinstance(u, str) and u not in pliegos]
    # La cara: el anuncio que no es la consulta previa, como en `avisos_adjudicacion`.
    cara = next((f for f in filas if f["estado"] != ESTADO_PREVIO), filas[0])
    return {
        "clave": clave,
        "id": cara["id"],
        "objeto": cara["objeto"],
        "organo": cara["organo"],
        "plazo": plazo,
        "pliegos": pliegos,
        "rectificaciones": sorted(str(f["id"]) for f in filas
                                  if (f["estado_origen"] or "").lower() == "corr"),
        "anulada": any(f["estado"] == ESTADO_ANULADA for f in filas),
    }


def _guardadas(con) -> dict[str, dict]:
    salida = {}
    for f in con.execute("SELECT clave, plazo, pliegos, rectificaciones, anulada"
                         " FROM avisos_cambios"):
        salida[f["clave"]] = {
            "plazo": f["plazo"],
            "pliegos": json.loads(f["pliegos"] or "[]"),
            "rectificaciones": json.loads(f["rectificaciones"] or "[]"),
            "anulada": bool(f["anulada"]),
        }
    return salida


def _apuntar(con, fotos: list[dict], *, solo_nuevas: bool = False) -> int:
    momento = db.ahora()
    verbo = "INSERT OR IGNORE" if solo_nuevas else "INSERT OR REPLACE"
    con.executemany(
        f"""{verbo} INTO avisos_cambios
               (clave, plazo, pliegos, rectificaciones, anulada, visto_en)
            VALUES (?, ?, ?, ?, ?, ?)""",
        [(f["clave"], f["plazo"], json.dumps(f["pliegos"], ensure_ascii=False),
          json.dumps(f["rectificaciones"]), int(f["anulada"]), momento) for f in fotos],
    )
    return len(fotos)


def _dia(fecha: str | None) -> str | None:
    return fecha[:10] if fecha else None


def cambios(antes: dict, ahora: dict) -> list[dict]:
    """Lo que ha cambiado entre dos fotos, en el orden en que se enseña."""
    salida = []
    if ahora["anulada"] and not antes["anulada"]:
        salida.append({"tipo": "anulada"})
    # Por día: una republicación que solo cambia la hora o la zona horaria no es noticia.
    a, b = _dia(antes["plazo"]), _dia(ahora["plazo"])
    if a and b and a != b:
        salida.append({"tipo": "plazo_ampliado" if b > a else "plazo_adelantado",
                       "antes": antes["plazo"], "ahora": ahora["plazo"]})
    elif b and not a:
        salida.append({"tipo": "plazo_publicado", "ahora": ahora["plazo"]})
    nuevos = [u for u in ahora["pliegos"] if u not in set(antes["pliegos"])]
    if nuevos:
        salida.append({"tipo": "documentos", "n": len(nuevos), "urls": nuevos})
    nuevas = [r for r in ahora["rectificaciones"] if r not in set(antes["rectificaciones"])]
    if nuevas:
        salida.append({"tipo": "rectificacion", "n": len(nuevas)})
    return salida


def pendientes(con) -> list[dict]:
    """Lo que sigues y ha cambiado desde la última vez que se enseñó.

    Lo que no tiene foto todavía no avisa: la tendrá en cuanto arranque el servidor.
    """
    guardadas = _guardadas(con)
    salida = []
    for clave in _claves_seguidas(con):
        antes = guardadas.get(clave)
        if antes is None:
            continue
        ahora = _foto(con, clave)
        if ahora is None:
            continue
        hechos = cambios(antes, ahora)
        if hechos:
            salida.append({
                "clave": clave, "id": ahora["id"], "objeto": ahora["objeto"],
                "organo": ahora["organo"], "plazo": ahora["plazo"], "cambios": hechos,
            })
    # Lo de plazo, primero: es lo que tiene fecha.
    salida.sort(key=lambda c: (not any(h["tipo"].startswith("plazo") or h["tipo"] == "anulada"
                                       for h in c["cambios"]), c["plazo"] or ""))
    return salida


def marcar_vistos(con, claves: list[str] | None = None) -> int:
    """«OK»: se apunta la foto de ahora de lo enseñado. Sin claves, de todo lo pendiente."""
    elegidas = None if claves is None else set(claves)
    fotos = [f for f in (_foto(con, c["clave"]) for c in pendientes(con)
                         if elegidas is None or c["clave"] in elegidas) if f]
    return _apuntar(con, fotos)


def reconocer(con, lic_id: int) -> int:
    """Al seguir algo: lo estás viendo tal como está ahora."""
    fotos = [f for f in (_foto(con, c) for c in _claves_seguidas(con, lic_id)) if f]
    return _apuntar(con, fotos)


def preparar(con) -> int:
    """La foto de lo que se sigue y aún no tiene ninguna. En cada arranque: es barato
    (solo lo que sigues) y recoge lo seguido por caminos que no pasan por `reconocer`."""
    guardadas = _guardadas(con)
    fotos = [f for f in (_foto(con, c) for c in _claves_seguidas(con) if c not in guardadas)
             if f]
    n = _apuntar(con, fotos, solo_nuevas=True)
    con.commit()
    return n
