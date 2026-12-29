"""Las exportaciones: el CSV de la bandeja y los Excel de cada vista."""

from __future__ import annotations

import sqlite3

from ._comun import Ambito
from ._bandeja import bandeja
from ._empresas import adjudicatarios
from ._vencimientos import (_dd_mm_aaaa, _ETIQUETA_ENCAJE, _ETIQUETA_ORIGEN_FIN,
                            _ETIQUETA_SEGUIMIENTO,
                            explicar_fin, vencimientos)
from ._siguiendo import siguiendo
from ._fichas import organismos


def _columnas_prospeccion():
    from ..excel import ENLACE, ENTERO, EUROS, FECHA, Columna

    return [
        Columna("Vence", FECHA, 11), Columna("Días", ENTERO, 7),
        Columna("Fecha de fin", ancho=11), Columna("Cómo se ha calculado", ancho=46),
        Columna("Encaje", ancho=9),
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
        Columna("Seguimiento", ancho=11), Columna("Volver a llamar", FECHA, 13),
        Columna("Nota", ancho=30),
        Columna("Ficha oficial", ENLACE, 40),
    ]


def _fila_prospeccion(e: dict) -> list:
    renovacion = e.get("renovacion") or {}
    return [
        e.get("fecha_fin"), e.get("dias_para_vencer"),
        _ETIQUETA_ORIGEN_FIN.get(e.get("fin_origen"), ""), explicar_fin(e),
        _ETIQUETA_ENCAJE.get(e.get("encaje"), ""),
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
        e["prospeccion"].get("llamar_el"), e["prospeccion"]["nota"], e["url_detalle"],
    ]


def prospeccion_excel(con: sqlite3.Connection, *, meses: int = 6, perfil: str | None = None,
                      ver_descartados: bool = False, q: str | None = None,
                      solo_partners: bool = False, orden: str = "fecha") -> bytes:
    """La lista de Vencimientos en un `.xlsx`: la ventana elegida, lo vencido hace poco, lo
    que no tiene fecha, lo de encaje dudoso y lo que se quedó sin adjudicar, cada cosa en su
    hoja y entera, sin el recorte de la pantalla.
    Con `q` o `solo_partners`, solo lo que se ve en pantalla."""
    from ..excel import Hoja, libro

    v = vencimientos(con, meses=meses, perfil=perfil, limite=100_000,
                     ver_descartados=ver_descartados, q=q, solo_partners=solo_partners,
                     orden=orden, limite_apartados=None)
    columnas = _columnas_prospeccion()
    hojas = [
        Hoja(f"Vencen en {meses} meses", columnas, [_fila_prospeccion(e) for e in v["items"]]),
        Hoja(f"Vencidos ({v['meses_vencidos']} meses)", columnas,
             [_fila_prospeccion(e) for e in v["vencidos"]]),
        Hoja("Sin fecha", columnas, [_fila_prospeccion(e) for e in v["sin_fecha"]]),
        Hoja("Encaje dudoso", columnas, [_fila_prospeccion(e) for e in v["dudosos"]]),
        Hoja("Sin adjudicar", columnas, [_fila_prospeccion(e) for e in v["sin_adjudicar"]]),
    ]
    return libro(hojas)


def para_csv(con: sqlite3.Connection, **filtros) -> tuple[list[str], list[list]]:
    filtros.setdefault("limite", 100000)
    datos = bandeja(con, **filtros)
    columnas = [
        "perfil", "puntuacion", "estado_revision", "dias_restantes", "organo", "objeto",
        "importe_referencia", "valor_estimado", "fecha_limite_presentacion",
        "fecha_publicacion", "estado",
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
    from ..excel import ENLACE, ENTERO, EUROS, FECHA, Columna

    return [
        Columna("Perfil", ancho=22), Columna("Estado triaje", ancho=13),
        Columna("Días restantes", ENTERO, 10), Columna("Fin de plazo", FECHA, 12),
        Columna("Publicada", FECHA, 12), Columna("Objeto", ancho=56),
        Columna("Órgano", ancho=38), Columna("Nivel admin", ancho=22),
        Columna("Comunidad", ancho=16), Columna("Importe (€)", EUROS, 14),
        Columna("Valor estimado (€)", EUROS, 15),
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
        round(it["valor_estimado"], 2) if it.get("valor_estimado") else None,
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
    from ..excel import Hoja, libro

    filtros.setdefault("limite", 100_000)
    datos = bandeja(con, **filtros)
    return libro([Hoja("Bandeja", _columnas_bandeja_excel(),
                       [_fila_bandeja_excel(it) for it in datos["items"]])])


def siguiendo_excel(con: sqlite3.Connection) -> bytes:
    """Exporta «Siguiendo» en un `.xlsx` con tres hojas: en plazo, cerradas y vencimientos."""
    from ..excel import Hoja, libro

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
    from ..excel import ENTERO, FECHA, Columna, Hoja, libro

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
    from ..excel import ENTERO, EUROS, Columna, Hoja, libro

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
