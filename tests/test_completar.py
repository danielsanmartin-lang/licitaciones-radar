"""Rellenar lo guardado con los ZIP ya descargados (`radar.completar`)."""

import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from radar import completar, db
from radar.model import Licitacion

ANTES = "2026-06-01T10:00:00+02:00"
AHORA = "2026-07-01T10:00:00+02:00"


def lic(**kw):
    base = dict(fuente="placsp:licitaciones", id_externo="licitaciones:1",
                objeto="Protección del correo", organo="Ayuntamiento de Prueba",
                valor_estimado=50000, estado="resuelta", adjudicatario="Empresa SA",
                fecha_actualizacion=AHORA)
    base.update(kw)
    return Licitacion(**base)


class ConBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.carpeta = Path(self.tmp.name)
        self.con = db.conectar(self.carpeta / "r.db")
        self.addCleanup(self.con.close)

    def fila(self):
        return self.con.execute("SELECT * FROM licitaciones").fetchone()

    def releer(self, **kw):
        return db.completar_enriquecidos(self.con, completar.ficha_ligera(lic(**kw)))


class TestReglas(ConBase):
    def test_los_grupos_son_todos_los_campos_enriquecidos(self):
        self.assertEqual(len(db.CAMPOS_ENRIQUECIDOS), len(set(db.CAMPOS_ENRIQUECIDOS)))
        self.assertLessEqual(set(db.CAMPOS_ENRIQUECIDOS), set(self.columnas()))

    def columnas(self):
        return [f[1] for f in self.con.execute("PRAGMA table_info(licitaciones)")]

    def test_la_misma_version_rellena_sin_tocar_la_huella_ni_el_historial(self):
        db.guardar(self.con, lic())
        antes = self.fila()
        self.assertTrue(self.releer(num_ofertas=4, peso_precio=60.0))
        f = self.fila()
        self.assertEqual((f["num_ofertas"], f["peso_precio"]), (4, 60.0))
        self.assertEqual(f["huella"], antes["huella"])
        n = self.con.execute("SELECT COUNT(*) FROM licitaciones_versiones").fetchone()[0]
        self.assertEqual(n, 1)

    def test_la_misma_version_no_borra_lo_que_ya_se_sabia(self):
        db.guardar(self.con, lic(num_ofertas=4))
        self.releer(peso_precio=60.0)
        self.assertEqual(self.fila()["num_ofertas"], 4)

    def test_la_misma_version_no_cambia_lo_que_ya_se_sabia(self):
        db.guardar(self.con, lic(nif_adjudicatario="***9760**"))
        self.assertTrue(self.releer(nif_adjudicatario="00000000T", num_ofertas=2))
        f = self.fila()
        self.assertEqual((f["nif_adjudicatario"], f["num_ofertas"]), ("***9760**", 2))

    def test_otra_version_solo_rellena_grupos_vacios(self):
        db.guardar(self.con, lic(peso_precio=60.0))
        self.releer(fecha_actualizacion=ANTES, peso_precio=40.0, peso_tecnico=60.0,
                    prorroga_meses=12)
        f = self.fila()
        self.assertEqual((f["peso_precio"], f["peso_tecnico"]), (60.0, None))
        self.assertEqual(f["prorroga_meses"], 12)

    def test_el_resultado_de_otro_ganador_no_se_copia(self):
        db.guardar(self.con, lic())
        self.assertFalse(self.releer(fecha_actualizacion=ANTES, adjudicatario="Otra SL",
                                     num_ofertas=9, nif_adjudicatario="B1"))
        self.assertIsNone(self.fila()["num_ofertas"])

    def test_el_backfill_tambien_rellena_lo_actualizado_despues_del_zip(self):
        db.guardar(self.con, lic())
        self.assertEqual(db.guardar(self.con, lic(fecha_actualizacion=ANTES, num_ofertas=3)),
                         "anterior")
        self.assertEqual(self.fila()["num_ofertas"], 3)

    def test_el_detalle_por_lote_entra_solo_si_faltaba(self):
        db.guardar(self.con, lic(raw={"lotes": [{"lote": "1"}, {"lote": "2"}]}))
        detalle = [{"lote": "1", "importe": 10}, {"lote": "2", "importe": 20}]
        self.releer(raw={"lotes": [{"lote": "1"}, {"lote": "2"}], "adjudicaciones": detalle})
        self.assertIn('"adjudicaciones"', self.fila()["raw"])
        self.assertFalse(self.releer(raw={"adjudicaciones": detalle[:1]}))

    def test_lo_que_no_esta_en_la_base_no_se_crea(self):
        self.assertFalse(self.releer(num_ofertas=4))
        self.assertIsNone(self.fila())


class TestZips(ConBase):
    def zip(self, nombre, atoms=("a.atom",)):
        with zipfile.ZipFile(self.carpeta / nombre, "w") as zf:
            for a in atoms:
                zf.writestr(a, a)

    def test_los_atoms_van_de_nuevo_a_viejo(self):
        self.assertEqual(
            completar.orden_atoms(["x_20250102_175752.atom", "x.atom", "leeme.txt",
                                   "x_20250102_175752_1.atom", "x_20251230_040052.atom"]),
            ["x.atom", "x_20251230_040052.atom", "x_20250102_175752_1.atom",
             "x_20250102_175752.atom"])

    def test_que_zips_se_leen(self):
        for n in ("licitaciones_2025.zip", "licitaciones_2026.zip", "agregadas_202612.zip",
                  "consultas_previas_2026.zip"):
            self.zip(n)
        (self.carpeta / "licitaciones_2024.zip").write_bytes(b"cortado")
        nombres = lambda **kw: [r.name for r, _ in completar.zips_en_cache(self.carpeta, **kw)]
        self.assertEqual(nombres(), ["agregadas_202612.zip", "licitaciones_2026.zip",
                                     "licitaciones_2025.zip"])
        self.assertEqual(nombres(anios=[2025]), ["licitaciones_2025.zip"])

    def test_manda_la_version_mas_nueva_de_las_que_no_son_la_guardada(self):
        db.guardar(self.con, lic(fecha_actualizacion="2026-12-01T10:00:00+01:00"))
        self.zip("licitaciones_2026.zip",
                 ["x_20260101_000000.atom", "x_20260601_000000.atom"])
        versiones = {b"x_20260601_000000.atom": lic(fecha_actualizacion=AHORA, num_ofertas=5),
                     b"x_20260101_000000.atom": lic(fecha_actualizacion=ANTES, num_ofertas=2)}
        with mock.patch("radar.sources.placsp.parsear_atom",
                        lambda datos, _: ([versiones[datos]], None, None)):
            r = completar.completar(self.con, cache=self.carpeta, procesos=1)
        self.assertEqual(r, {"zips": 1, "leidas": 2, "escritas": 1})
        self.assertEqual(self.fila()["num_ofertas"], 5)

    def test_sin_zips_lo_dice(self):
        self.assertEqual(completar.completar(self.con, cache=self.carpeta)["zips"], 0)


if __name__ == "__main__":
    unittest.main()
