"""Histórico de bajas por organismo y tipo de servicio (ver `radar/bajas.py`).

Lo que se protege: la mediana por temática con el mercado al lado; el mínimo de
contratos para dar mediana; que los anuncios de PLACSP con varios lotes no cuenten (el
primer lote contra el total); y que un expediente con varios anuncios cuente una vez, con
su adjudicación más reciente.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from radar import bajas, db
from radar.model import Licitacion


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.con = db.conectar(Path(self.dir.name) / "t.db")
        self.addCleanup(self.con.close)
        bajas._MEMO.clear()
        self.n = 0

    def alta(self, organo, cats, pres, adj, *, grupo=None, fecha="2026-01-10",
             lotes=None) -> int:
        self.n += 1
        ide = f"x{self.n}"
        db.guardar(self.con, Licitacion(
            fuente="prueba", id_externo=ide, objeto=f"Contrato {ide}", organo=organo,
            importe_sin_iva=pres, importe_adjudicacion=adj, fecha_adjudicacion=fecha,
            adjudicatario="Empresa", estado="adjudicada", clave_grupo=grupo or ide,
            raw={"lotes": lotes} if lotes else {}))
        lic_id = self.con.execute(
            "SELECT id FROM licitaciones WHERE id_externo = ?", (ide,)).fetchone()[0]
        for c in cats:
            self.con.execute("INSERT INTO categorias (licitacion_id, categoria) VALUES (?, ?)",
                             (lic_id, c))
        self.con.commit()
        return lic_id


class TestOrganismo(Base):
    def setUp(self):
        super().setUp()
        for adj in (90, 80, 70):  # bajas del 10, 20 y 30 % en ciberseguridad
            self.alta("Ayto", ["ciberseguridad"], 100, adj)
        self.alta("Ayto", ["licencias"], 100, 95)  # una sola en licencias
        for adj in (99, 98, 97):  # el resto del mercado en ciberseguridad
            self.alta("Otro", ["ciberseguridad"], 100, adj)

    def test_por_tematica_y_con_el_mercado(self):
        b = bajas.de_organismo(self.con, "Ayto")
        cyber = next(f for f in b["por_categoria"] if f["categoria"] == "ciberseguridad")
        self.assertEqual((cyber["mediana"], cyber["comparables"]), (20.0, 3))
        self.assertEqual(cyber["mercado"], 6.5, "mediana de 1, 2, 3, 10, 20 y 30")
        self.assertEqual(b["total"]["comparables"], 4)

    def test_con_menos_de_tres_no_hay_mediana(self):
        b = bajas.de_organismo(self.con, "Ayto")
        licencias = next(f for f in b["por_categoria"] if f["categoria"] == "licencias")
        self.assertIsNone(licencias["mediana"])
        self.assertEqual(licencias["comparables"], 1)

    def test_sin_nada_comparable_no_hay_bloque(self):
        self.assertIsNone(bajas.de_organismo(self.con, "Nadie"))

    def test_para_una_licitacion(self):
        b = bajas.para_licitacion(self.con, "Ayto", ["ciberseguridad", "resto"])
        self.assertEqual([f["categoria"] for f in b["por_categoria"]], ["ciberseguridad"])
        self.assertEqual(b["por_categoria"][0]["mediana"], 20.0)
        self.assertEqual(b["organismo"]["mediana"], 15.0, "mediana de 5, 10, 20 y 30")


class TestQueNoCuenta(Base):
    def test_los_anuncios_con_varios_lotes(self):
        lotes = [{"lote": "1"}, {"lote": "2"}]
        for _ in range(3):
            self.alta("Ayto", ["software"], 1000, 100, lotes=lotes)
        self.assertIsNone(bajas.de_organismo(self.con, "Ayto"))

    def test_un_expediente_cuenta_una_vez_con_su_ultima_adjudicacion(self):
        self.alta("Ayto", ["software"], 100, 50, grupo="g", fecha="2025-01-01")
        self.alta("Ayto", ["software"], 100, 90, grupo="g", fecha="2026-01-01")
        b = bajas.de_organismo(self.con, "Ayto")
        self.assertEqual(b["total"]["comparables"], 1)
        bajas_ok = bajas._estadisticas(self.con)["mercado"]["software"]
        self.assertEqual(bajas_ok["comparables"], 1)

    def test_lo_adjudicado_por_lo_mismo_que_se_licito(self):
        for _ in range(3):
            self.alta("Ayto", ["software"], 100, 100)
        self.assertIsNone(bajas.de_organismo(self.con, "Ayto"))


if __name__ == "__main__":
    unittest.main()
