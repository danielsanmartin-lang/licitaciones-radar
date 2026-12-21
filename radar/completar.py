"""Releer los ZIP ya descargados para rellenar lo que un radar viejo no leía.

La 2.9.0 empezó a leer de PLACSP cuántas ofertas se presentan, los criterios de
adjudicación, las prórrogas, el contacto del órgano y el importe de cada lote. Pero solo
en lo que entraba a partir de ahí: medido en una base real, 9 de 533 anuncios de la
bandeja tenían el número de ofertas, y «¿Cuántos compiten?» salía vacío. El dato estaba en
los ZIP anuales de `data/cache`, que ya se habían bajado.

`ingest --backfill` también los relee, pero hace mucho más de lo que hace falta: guarda
cada ficha entera, vuelve a pedir el ZIP del año en curso —1,3 GB— y reevalúa. Aquí no se
descarga nada, no se crean fichas y no cambia ninguna coincidencia: solo se rellena (ver
`db.completar_enriquecidos`).

Interpretar los atom es casi todo el tiempo —unos cinco minutos por año—, así que se reparte
entre procesos. Escribe uno solo, que es como funciona SQLite, y por lotes: mientras
corre se puede seguir triando.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import zipfile
from collections import deque
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Callable, Iterable

from . import db, rutas

# Los conjuntos de PLACSP que publican resultado. Las consultas previas no tienen, y los
# contratos menores no se descargan.
CONJUNTOS = ("licitaciones", "agregadas")
FICHEROS_POR_TAREA = 12
PROCESOS_MAXIMO = 4

_NOMBRE_ZIP = re.compile(r"^(?P<conjunto>[a-z_]+)_(?P<periodo>\d{4}(?:\d{2})?)\.zip$")
_MARCA_ATOM = re.compile(r"_(\d{8}_\d{6})(?:_(\d+))?\.atom$")


def zips_en_cache(cache: Path | None = None, anios: Iterable[int] = ()) -> list[tuple[Path, str]]:
    """Los ZIP legibles, del periodo más nuevo al más viejo, con su conjunto."""
    cache = Path(cache or rutas.CACHE)
    anios = {str(a) for a in anios}
    hallados = []
    for ruta in cache.glob("*.zip"):
        m = _NOMBRE_ZIP.match(ruta.name)
        if not m or m["conjunto"] not in CONJUNTOS:
            continue
        if anios and m["periodo"][:4] not in anios:
            continue
        if zipfile.is_zipfile(ruta):
            hallados.append((m["periodo"], ruta, m["conjunto"]))
    # «202612» antes que «2026» y este antes que «2025»: manda lo más reciente.
    hallados.sort(key=lambda x: (x[0][:4], x[0][4:]), reverse=True)
    return [(ruta, conjunto) for _, ruta, conjunto in hallados]


def orden_atoms(nombres: Iterable[str]) -> list[str]:
    """Los .atom de un ZIP, del más nuevo al más viejo.

    El que no lleva fecha en el nombre es la cabeza del feed. El orden importa: una misma
    licitación sale una vez por cada cambio, y de las versiones que no son la guardada se
    queda la primera que se lee.
    """
    def clave(nombre: str):
        m = _MARCA_ATOM.search(nombre)
        return (m[1], int(m[2] or 0)) if m else ("99999999_999999", 0)

    return sorted((n for n in nombres if n.endswith(".atom")), key=clave, reverse=True)


def ficha_ligera(lic) -> dict | None:
    """Lo que necesita `db.completar_enriquecidos`, o None si no trae nada que rellenar."""
    d = {c: getattr(lic, c) for c in db.CAMPOS_ENRIQUECIDOS}
    d["documentos"] = lic.documentos_json
    d["adjudicatario_pyme"] = lic.adjudicatario_pyme_int
    raw = lic.raw or {}
    if raw.get("adjudicaciones"):
        d["raw"] = json.dumps(raw, ensure_ascii=False, default=str)
    d = {c: v for c, v in d.items() if v is not None}
    if not d:
        return None
    d.update(fuente=lic.fuente, id_externo=lic.id_externo,
             fecha_actualizacion=lic.fecha_actualizacion, adjudicatario=lic.adjudicatario)
    return d


def _leer(tarea: tuple[str, str, list[str]]) -> list[dict]:
    """En otro proceso: interpreta unos cuantos .atom de un ZIP."""
    from .sources.placsp import parsear_atom

    ruta, conjunto, nombres = tarea
    fichas = []
    with zipfile.ZipFile(ruta) as zf:
        for nombre in nombres:
            licitaciones, _, _ = parsear_atom(zf.read(nombre), conjunto)
            fichas.extend(f for f in map(ficha_ligera, licitaciones) if f)
    return fichas


def _en_ventana(grupo: ProcessPoolExecutor, procesos: int):
    """Como `grupo.map`, en orden, pero sin adelantarse más de unas tareas.

    `map` las encarga todas de golpe: si leer va más deprisa que escribir, el año entero
    —cientos de miles de fichas— se acumula en memoria esperando su turno.
    """
    def mapa(funcion, tareas):
        pendientes: deque = deque()
        for tarea in tareas:
            pendientes.append(grupo.submit(funcion, tarea))
            if len(pendientes) >= procesos * 2:
                yield pendientes.popleft().result()
        while pendientes:
            yield pendientes.popleft().result()

    return mapa


def completar(con: sqlite3.Connection, *, cache: Path | None = None, anios: Iterable[int] = (),
              procesos: int | None = None, avisar: Callable[[str], None] = lambda _: None) -> dict:
    """Relee los ZIP y rellena. Devuelve cuántas fichas ha mirado y escrito."""
    zips = zips_en_cache(cache, anios)
    total = {"zips": len(zips), "leidas": 0, "escritas": 0}
    if not zips:
        return total
    if procesos is None:
        procesos = min(PROCESOS_MAXIMO, max(1, (os.cpu_count() or 2) - 1))

    def recorrer(mapa):
        for ruta, conjunto in zips:
            with zipfile.ZipFile(ruta) as zf:
                nombres = orden_atoms(zf.namelist())
            tareas = [(str(ruta), conjunto, nombres[i:i + FICHEROS_POR_TAREA])
                      for i in range(0, len(nombres), FICHEROS_POR_TAREA)]
            leidas = escritas = 0
            # Los dos mapas conservan el orden de las tareas, y de él depende qué versión manda.
            for fichas in mapa(_leer, tareas):
                for f in fichas:
                    leidas += 1
                    escritas += db.completar_enriquecidos(con, f)
                con.commit()
            total["leidas"] += leidas
            total["escritas"] += escritas
            avisar(f"  {ruta.name}: {leidas:,} anuncios leídos, {escritas:,} rellenados"
                   .replace(",", "."))

    if procesos == 1:
        recorrer(map)
    else:
        with ProcessPoolExecutor(max_workers=procesos) as grupo:
            recorrer(_en_ventana(grupo, procesos))
    return total
