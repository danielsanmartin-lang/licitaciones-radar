"""El «hoy» de las consultas es el de quien usa la aplicación, no el de UTC.

`date('now')` de SQLite es UTC y `date.today()` es hora local. En España, entre medianoche
y la una —las dos en verano— son días distintos: lo que cerró ayer seguía «en plazo» en la
lista y en los contadores, mientras su tarjeta decía que había cerrado hace un día.

Aquí se fuerza una zona a 24 horas de UTC, en la que los dos días no coinciden nunca, para
que el fallo salga a cualquier hora y no solo de madrugada.
"""

from __future__ import annotations

import os
import re
import tempfile
import time
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

from radar import consultas, db
from radar.model import Licitacion

RADAR = Path(consultas.__file__).resolve().parent.parent


def dia(desplazamiento: int) -> str:
    return (date.today() + timedelta(days=desplazamiento)).isoformat()


class EnOtraZona:
    """Una base en una zona en la que hoy no es el día de UTC."""

    ZONA: str

    def setUp(self):
        entorno = mock.patch.dict(os.environ, TZ=self.ZONA)
        self.addCleanup(time.tzset)  # la última: con la zona ya devuelta
        entorno.start()
        self.addCleanup(entorno.stop)
        time.tzset()
        for memo in (consultas._MEMO, consultas._MEMO_FICHAS):
            memo.clear()
            self.addCleanup(memo.clear)
        carpeta = tempfile.TemporaryDirectory()
        self.addCleanup(carpeta.cleanup)
        self.con = db.conectar(Path(carpeta.name) / "t.db")
        self.addCleanup(self.con.close)
        utc = self.con.execute("SELECT date('now')").fetchone()[0]
        self.assertNotEqual(utc, date.today().isoformat())

    def alta(self, ide, **campos):
        db.guardar(self.con, Licitacion(**{**dict(
            fuente="prueba", id_externo=ide, objeto=ide, organo="Órgano", estado="publicada",
            fecha_publicacion=dia(-20), clave_grupo=f"g-{ide}"), **campos}))
        self.con.execute(
            "INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en)"
            " SELECT id, 'p', 3.0, 'm', ? FROM licitaciones WHERE id_externo = ?",
            (db.ahora(), ide))
        self.con.commit()

    def test_lo_que_cierra_hoy_esta_abierto_y_lo_de_ayer_no(self):
        for ide, n in (("ayer", -1), ("hoy", 0), ("mañana", 1)):
            self.alta(ide, fecha_limite_presentacion=dia(n))

        def salen(**filtros):
            return {it["objeto"]: it["dias_restantes"]
                    for it in consultas.bandeja(self.con, **filtros)["items"]}

        self.assertEqual(salen(), {"hoy": 0, "mañana": 1})
        self.assertEqual(salen(solo_vivas=False, cierran_en_dias=0), {"hoy": 0})
        self.assertEqual(consultas.contar(self.con), 2)
        # Por urgencia, lo vencido va al final: el orden usa el mismo día.
        self.assertEqual(list(salen(solo_vivas=False, orden="urgencia"))[-1], "ayer")

    def test_vencimientos_cuenta_los_dias_desde_hoy(self):
        for ide, n in (("ayer", -1), ("hoy", 0), ("mañana", 1)):
            self.alta(ide, estado="adjudicada", adjudicatario="ACME SA",
                      fecha_adjudicacion=dia(-10), fecha_fin_prevista=dia(n))
        v = consultas.vencimientos(self.con, meses=6)
        self.assertEqual({it["objeto"]: it["dias_para_vencer"] for it in v["items"]},
                         {"hoy": 0, "mañana": 1})


# En la notación POSIX el signo va al revés: «-24» es ir un día por delante de UTC, que es
# el caso de España de madrugada.
@unittest.skipUnless(hasattr(time, "tzset"), "sin tzset no se puede cambiar de zona")
class TestUnDiaPorDelante(EnOtraZona, unittest.TestCase):
    ZONA = "RADAR-24"


@unittest.skipUnless(hasattr(time, "tzset"), "sin tzset no se puede cambiar de zona")
class TestUnDiaPorDetras(EnOtraZona, unittest.TestCase):
    ZONA = "RADAR+24"


class TestNadieUsaElDiaDeUTC(unittest.TestCase):
    def test_ninguna_consulta_usa_el_dia_de_utc(self):
        """El resto de sitios: cada `'now'` de SQLite lleva detrás su `'localtime'`."""
        sueltos = [f"{f.relative_to(RADAR)}:{n}" for f in sorted(RADAR.rglob("*.py"))
                   for n, linea in enumerate(f.read_text(encoding="utf-8").splitlines(), 1)
                   if re.search(r"'now'(?!, 'localtime')", linea)]
        self.assertEqual(sueltos, [])


if __name__ == "__main__":
    unittest.main()
