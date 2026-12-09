"""Conector de Cataluña (Socrata `ybgg-dgi6`).

Hasta la 2.8.0 no tenía tests y perdía casi todo sin que se notara:

- el `like` de Socrata distingue acentos y los términos de los perfiles van sin ellos
  («conscienciacio» daba 0 filas; «conscienciació», 115);
- el cursor iba por la fecha de anuncio, así que la adjudicación de algo anunciado hace
  semanas no volvía nunca, y lo que no tiene anuncio (consultas preliminares, anuncios
  previos, alertas) no entraba ni una vez.
"""

import unittest
import urllib.parse
from datetime import date
from unittest import mock

from radar.model import ESTADO_FORMALIZADA, ESTADO_PREVIO
from radar.sources import catalunya
from radar.sources.catalunya import FuenteCatalunya, construir_where, parsear_fila


class TestPatron(unittest.TestCase):
    def test_las_vocales_viajan_como_comodin(self):
        self.assertEqual(catalunya._patron("conscienciacio"), "%C_NSC__NC__C__%")

    def test_casa_con_tilde_y_sin_ella(self):
        """El comodín `_` de SoQL vale un carácter: la «Ó» de «INFORMACIÓ» y la «O»."""
        patron = catalunya._patron("seguretat de la informacio")
        self.assertTrue(patron.endswith("_NF_RM_C__%"))
        self.assertNotIn("O", patron.strip("%").replace("_", ""))

    def test_escapa_las_comillas(self):
        self.assertIn("''", catalunya._patron("l'ens"))


class TestWhere(unittest.TestCase):
    def test_ingesta_diaria_por_marca_de_socrata(self):
        w = construir_where(cpv=["80510000"], terminos=["phishing"],
                            actualizado_desde="2026-12-09T09:00:17.007Z")
        self.assertIn("starts_with(codi_cpv, '80510000')", w)
        self.assertIn("upper(objecte_contracte) like '%PH_SH_NG%'", w)
        self.assertIn(":updated_at >= '2026-12-09T09:00:17.007Z'", w)
        self.assertNotIn("data_publicacio_anunci >=", w)

    def test_fuera_la_publicacion_agregada(self):
        """1,8 millones de filas de contratos menores que antes no entraban por no tener
        anuncio: con `:updated_at` hay que dejarlas fuera a propósito."""
        w = construir_where(cpv=[], terminos=["x"])
        self.assertIn("fase_publicacio != 'Publicació agregada de contractes'", w)

    def test_historico_por_anuncio_o_la_fase_que_lo_sustituye(self):
        w = construir_where(cpv=[], terminos=["x"], desde=date(2025, 1, 1),
                            hasta=date(2026, 1, 1))
        self.assertIn("coalesce(data_publicacio_anunci, data_publicacio_consulta", w)
        self.assertIn(">= '2025-01-01T00:00:00'", w)
        self.assertIn("< '2026-01-01T00:00:00'", w)


class TestDesdeCursor(unittest.TestCase):
    def setUp(self):
        self.f = FuenteCatalunya([], [], dias_ventana=30)

    def test_sin_cursor_la_ventana_de_la_primera_vez(self):
        self.assertEqual(self.f.desde_cursor(None, hoy=date(2026, 12, 9)),
                         "2026-11-09T00:00:00")

    def test_con_marca_de_socrata_esa_misma(self):
        self.assertEqual(self.f.desde_cursor("2026-12-09T09:00:17.007Z"),
                         "2026-12-09T09:00:17.007Z")

    def test_un_cursor_viejo_recupera_sesenta_dias_una_vez(self):
        self.assertEqual(self.f.desde_cursor("2026-12-09"), "2026-10-10T00:00:00")


class TestFila(unittest.TestCase):
    def test_consulta_preliminar_sin_anuncio(self):
        lic = parsear_fila({
            "id_intern": "abc", "codi_expedient": "E/1",
            "fase_publicacio": "Consulta preliminar del mercat",
            "data_publicacio_consulta": "2026-11-20T10:00:00.000",
        })
        self.assertEqual(lic.estado, ESTADO_PREVIO)
        self.assertEqual(lic.fecha_publicacion, "2026-11-20T10:00:00")

    def test_la_actualizacion_es_la_fase_mas_reciente(self):
        """Con solo la de adjudicación, una formalización posterior parecía más vieja."""
        lic = parsear_fila({
            "id_intern": "abc", "fase_publicacio": "Formalització",
            "data_publicacio_anunci": "2026-09-01T00:00:00.000",
            "data_publicacio_adjudicacio": "2026-10-15T00:00:00.000",
            "data_publicacio_formalitzacio": "2026-11-03T00:00:00.000",
        })
        self.assertEqual(lic.fecha_actualizacion[:10], "2026-11-03")

    def test_fases_que_faltaban(self):
        casos = {"Execució": ESTADO_FORMALIZADA, "Alerta futura": ESTADO_PREVIO}
        for fase, estado in casos.items():
            with self.subTest(fase=fase):
                self.assertEqual(catalunya._estado(fase, None), estado)


class TestIncremental(unittest.TestCase):
    def test_pregunta_la_ultima_carga_y_la_usa_de_cursor_y_frescura(self):
        pedidas = []

        def falso(url, **_):
            pedidas.append(urllib.parse.unquote_plus(url))
            if "max(:updated_at)" in pedidas[-1]:
                return [{"m": "2026-12-09T09:00:17.007Z"}]
            return [{"id_intern": "x1", "fase_publicacio": "Adjudicació",
                     "data_publicacio_adjudicacio": "2026-12-09T00:00:00.000"}]

        f = FuenteCatalunya([], ["phishing"])
        with mock.patch.object(catalunya.net, "descargar_json", side_effect=falso):
            filas = list(f.incremental("2026-12-08T09:00:00.000Z"))

        self.assertEqual(len(filas), 1)
        self.assertEqual(f.cursor_nuevo(), "2026-12-09T09:00:17.007Z")
        self.assertEqual(f.frescura(), "2026-12-09T09:00:17.007Z")
        self.assertIn(":updated_at >= '2026-12-08T09:00:00.000Z'", pedidas[1])
        self.assertIn("$order=:updated_at ASC, :id ASC", pedidas[1])


if __name__ == "__main__":
    unittest.main()
