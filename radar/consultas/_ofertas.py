"""Lo que has presentado: con quién, por cuánto, si se ganó y, si no, quién y a qué precio.

La herramienta ya decía quién se llevaba cada contrato, pero no guardaba qué se había
ofertado, así que no había forma de saber cuántas se ganan ni contra quién se pierde. Lo
apunta una persona (tabla `ofertas`, por expediente, como `prospeccion`); quién ganó y por
cuánto sale de la adjudicación.
"""

from __future__ import annotations

import re
import sqlite3

from .. import db
from ..model import ESTADO_ANULADA, ESTADO_RESUELTA
from ._comun import empresas_en, normalizar_empresa, partners_de

# «desierta» es también anulada, renuncia o desistimiento: no la ha ganado nadie.
RESULTADOS_OFERTA = ("ganada", "perdida", "desierta")


def _leer_importe(valor) -> float | None:
    """Un importe como se escribe aquí («135.000,50 €») o como número. None si va vacío."""
    if valor is None or isinstance(valor, bool):
        return None
    if isinstance(valor, (int, float)):
        importe = float(valor)
    else:
        t = re.sub(r"[\s€]", "", str(valor))
        if not t:
            return None
        # Sin coma, el punto es de miles si parte en grupos de tres: «135.000» son
        # ciento treinta y cinco mil, y «135.5», ciento treinta y cinco con cinco.
        if "," in t or re.fullmatch(r"\d{1,3}(\.\d{3})+", t):
            t = t.replace(".", "").replace(",", ".")
        if not re.fullmatch(r"\d+(\.\d+)?", t):
            raise ValueError(f"«{valor}» no es un importe")
        importe = float(t)
    if not 0 <= importe < 1e12:
        raise ValueError(f"«{valor}» no es un importe")
    return importe or None


def clave_de(con: sqlite3.Connection, lic_id: int) -> str:
    fila = con.execute("SELECT id, clave_grupo FROM licitaciones WHERE id = ?",
                       (lic_id,)).fetchone()
    if fila is None:
        raise ValueError("esa licitación no existe")
    return fila["clave_grupo"] or str(fila["id"])


def fijar_oferta(con: sqlite3.Connection, lic_id: int, **cambios) -> dict:
    """Apunta lo ofertado en el expediente de `lic_id`. Devuelve cómo queda (`oferta_de`).

    `cambios` admite `importe`, `con_quien` y `resultado`; vacío, borra ese dato, y el
    resultado vuelve a salir de la adjudicación. Lo que no se pasa no se toca, y cada uno
    va a su columna en una sola sentencia, por lo mismo que en `fijar_prospeccion`.
    """
    clave = clave_de(con, lic_id)
    columnas = {}
    if "importe" in cambios:
        columnas["importe"] = _leer_importe(cambios["importe"])
    for campo in ("con_quien", "resultado"):
        if campo in cambios:
            columnas[campo] = " ".join(str(cambios[campo] or "").split()) or None
    if columnas.get("resultado") not in (None, *RESULTADOS_OFERTA):
        raise ValueError(f"resultado no válido: {columnas['resultado']}. "
                         f"Válidos: {', '.join(RESULTADOS_OFERTA)}")
    if columnas:
        con.execute(
            f"""INSERT INTO ofertas (clave, {", ".join(columnas)}, actualizado_en)
                VALUES (?, {", ".join("?" * len(columnas))}, ?)
                ON CONFLICT(clave) DO UPDATE SET
                    {", ".join(f"{c} = excluded.{c}" for c in columnas)},
                    actualizado_en = excluded.actualizado_en""",
            (clave, *columnas.values(), db.ahora()))
        con.commit()
    return oferta_de(con, clave)


def oferta_de(con: sqlite3.Connection, clave: str) -> dict:
    """Lo ofertado en un expediente y en qué quedó.

    `resultado` es el que se haya marcado o, si no se ha marcado, el que se deduce de la
    adjudicación: ganada si entre las adjudicatarias está con quien se fue (`con_quien`),
    perdida si no está. Sin `con_quien` no se deduce: hay que decirlo. `decidido` dice si
    lo ha marcado una persona.
    """
    suya = con.execute("SELECT importe, con_quien, resultado FROM ofertas WHERE clave = ?",
                       (clave,)).fetchone()
    importe, con_quien, marcado = tuple(suya) if suya else (None, None, None)
    # Sin `clave_grupo` la clave es el id; un `clave_grupo` nunca es solo cifras.
    donde = "id = ? AND clave_grupo IS NULL" if clave.isdigit() else "clave_grupo = ?"
    anuncios = con.execute(
        f"""SELECT adjudicatario, importe_adjudicacion, fecha_adjudicacion, estado
              FROM licitaciones WHERE {donde}
             ORDER BY fecha_adjudicacion IS NULL, fecha_adjudicacion DESC,
                      fecha_publicacion DESC, id DESC""", (clave,)).fetchall()
    # El mismo ganador sale en varios anuncios (PLACSP y TED, adjudicación y
    # formalización), con el nombre escrito de otra forma. Por lotes sí puede haber varios.
    ganadores: dict = {}
    for a in anuncios:
        if a["adjudicatario"]:
            empresas = frozenset(normalizar_empresa(n) or n
                                 for n in empresas_en(a["adjudicatario"]))
            g = ganadores.setdefault(empresas, {
                "adjudicatario": a["adjudicatario"], "importe": None,
                "fecha": a["fecha_adjudicacion"]})
            g["importe"] = g["importe"] or a["importe_adjudicacion"]
    ganadores = list(ganadores.values())

    deducido = None
    if ganadores and con_quien:
        nosotros = [(normalizar_empresa(con_quien) or con_quien, con_quien)]
        deducido = ("ganada" if any(partners_de(g["adjudicatario"], nosotros)
                                    for g in ganadores) else "perdida")
    elif not ganadores and any(a["estado"] in (ESTADO_RESUELTA, ESTADO_ANULADA)
                               for a in anuncios):
        deducido = "desierta"
    return {
        "clave": clave, "importe": importe, "con_quien": con_quien,
        "resultado": marcado or deducido, "decidido": marcado is not None,
        "ganadores": ganadores,
    }


def anotar_ofertas(con: sqlite3.Connection, items: list[dict]) -> list[dict]:
    """Pone `oferta` en los que has presentado."""
    for it in items:
        if it.get("estado_revision") == "presentada":
            it["oferta"] = oferta_de(con, it.get("clave_grupo") or str(it["id"]))
    return items


def resumen_presentadas(items: list[dict]) -> dict | None:
    """Cuántas de lo presentado se han ganado, y contra quién se pierden. None si no hay."""
    ofertas = [it["oferta"] for it in items if it.get("oferta")]
    if not ofertas:
        return None
    cuantas = {r: sum(o["resultado"] == r for o in ofertas) for r in RESULTADOS_OFERTA}
    ganado = sum((o["ganadores"][0]["importe"] if len(o["ganadores"]) == 1 else None)
                 or o["importe"] or 0
                 for o in ofertas if o["resultado"] == "ganada")
    rivales: dict = {}
    for o in ofertas:
        if o["resultado"] != "perdida":
            continue
        # Una vez por oferta, aunque se llevara varios lotes.
        for clave, nombre in {normalizar_empresa(n): n for g in o["ganadores"]
                              for n in empresas_en(g["adjudicatario"])}.items():
            rivales.setdefault(clave, {"empresa": nombre, "veces": 0})["veces"] += 1
    return {
        "total": len(ofertas),
        "ganadas": cuantas["ganada"], "perdidas": cuantas["perdida"],
        "desiertas": cuantas["desierta"],
        "pendientes": len(ofertas) - sum(cuantas.values()),
        "ganado": ganado or None,
        "rivales": sorted(rivales.values(), key=lambda r: (-r["veces"], r["empresa"]))[:3],
    }
