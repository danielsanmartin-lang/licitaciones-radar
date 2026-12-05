"""Lotes que encajan dentro de licitaciones grandes (ver `matching._lotes_que_encajan`).

Lo que se protege:

- De una licitación con varios lotes, la coincidencia apunta el lote que casa y lo que
  vale, y la Bandeja ordena y filtra por ese importe, no por el total.
- Si casan todos los lotes, encaja la licitación entera: no se apunta ninguno.
- Una exclusión que viene de OTRO lote no tira la licitación si un lote casa limpio.
- La tarjeta sigue siendo la licitación entera, con su importe total.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from radar import consultas, db, matching
from radar.model import Licitacion


def perfil() -> matching.Perfil:
    return matching.Perfil(
        nombre="Concienciación", terminos_fuertes=["phishing"],
        terminos_debiles=["concienci"], contexto_requerido=["ciberseguridad"],
        excluir=["obras de"]).preparar()


def lote(n, nombre, importe):
    return {"lote": str(n), "nombre": nombre, "descripcion": None, "cpv": [],
            "importe": None if importe is None else f"{importe:.2f}"}


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.con = db.conectar(Path(self.dir.name) / "t.db")
        self.addCleanup(self.con.close)

    def alta(self, ide, objeto, lotes, *, total) -> int:
        db.guardar(self.con, Licitacion(
            fuente="placsp:licitaciones", id_externo=ide, objeto=objeto,
            organo="Ayuntamiento", importe_sin_iva=total, estado="publicada",
            fecha_publicacion="2026-11-01T00:00:00",
            fecha_limite_presentacion="2099-01-01T00:00:00",
            lote_desc="\n".join(f"{l['nombre']}" for l in lotes),
            raw={"lotes": lotes, "id_entry": ide}))
        self.con.commit()
        return self.con.execute("SELECT id FROM licitaciones WHERE id_externo = ?",
                                (ide,)).fetchone()[0]

    def match(self, lic_id):
        return self.con.execute("SELECT * FROM matches WHERE licitacion_id = ?",
                                (lic_id,)).fetchone()

    def evaluar(self):
        return matching.reevaluar(self.con, [perfil()])


class TestLotes(Base):
    def test_apunta_el_lote_que_casa_y_su_importe(self):
        lic = self.alta("a", "Servicios para el Ayuntamiento", [
            lote(1, "Mantenimiento de jardines", 1_000_000),
            lote(3, "Lote 3: Campaña de phishing simulado", 85_000),
            lote(4, "Limpieza", 1_015_000)], total=2_100_000)
        self.evaluar()
        m = self.match(lic)
        self.assertIsNotNone(m)
        self.assertEqual(m["importe_lotes"], 85_000)
        [it] = consultas.bandeja(self.con)["items"]
        self.assertEqual([l["lote"] for l in it["lotes_encajan"]], ["3"])
        self.assertEqual(it["importe_referencia"], 2_100_000, "la tarjeta es la licitación")

    def test_si_casan_todos_encaja_la_licitacion(self):
        lic = self.alta("b", "Formación en phishing", [
            lote(1, "Ayuntamiento A", 10_000), lote(2, "Ayuntamiento B", 20_000)],
            total=30_000)
        self.evaluar()
        self.assertIsNone(self.match(lic)["lotes"])

    def test_una_exclusion_de_otro_lote_no_la_tira(self):
        lic = self.alta("c", "Contratación de servicios municipales", [
            lote(1, "Campaña de phishing para la plantilla", 15_000),
            lote(2, "Obras de adecuación del edificio", 55_000)], total=70_000)
        self.evaluar()
        m = self.match(lic)
        self.assertIsNotNone(m, "el lote 1 casa limpio")
        self.assertTrue(m["motivo"].startswith("lote 1:"))
        self.assertEqual(m["importe_lotes"], 15_000)

    def test_ordena_y_filtra_por_lo_que_encaja(self):
        grande = self.alta("g", "Servicios varios", [
            lote(1, "Phishing simulado", 40_000), lote(2, "Jardinería", 960_000)],
            total=1_000_000)
        mediana = self.alta("m", "Campaña de phishing", [], total=200_000)
        self.evaluar()
        orden = [it["id"] for it in consultas.bandeja(self.con, orden="importe")["items"]]
        self.assertEqual(orden, [mediana, grande])
        caben = consultas.bandeja(self.con, importe_max=50_000)
        self.assertEqual([it["id"] for it in caben["items"]], [grande])
        self.assertEqual(caben["total"], 1, "el contador cuenta lo mismo que la lista")
        grandes = consultas.bandeja(self.con, importe_min=100_000)
        self.assertEqual([it["id"] for it in grandes["items"]], [mediana])

    def test_al_dejar_de_casar_el_lote_se_borra(self):
        lic = self.alta("d", "Servicios", [
            lote(1, "Phishing simulado", 40_000), lote(2, "Jardinería", 960_000)],
            total=1_000_000)
        self.evaluar()
        self.con.execute("UPDATE licitaciones SET raw = '{}' WHERE id = ?", (lic,))
        self.con.execute("UPDATE preferencias SET valor = 'x' WHERE clave = ?",
                         (matching.CLAVE_HUELLA_PERFILES,))
        self.evaluar()
        self.assertIsNone(self.match(lic)["lotes"])


if __name__ == "__main__":
    unittest.main()
