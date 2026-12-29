"""El importe que se enseña es el presupuesto base, con el valor estimado al lado.

El caso real: un contrato de Mutua Universal de 68.050 € salía en la Bandeja y en su ficha
con 139.503 €, que es el valor estimado y suma prórrogas y modificaciones posibles.

Lo que se protege:

- La tarjeta, el filtro por importe, la ordenación, «Otras licitaciones» y las
  exportaciones usan la misma cifra. Si la tarjeta dice 68.050 €, «desde 100.000 €» no
  puede traerla.
- TED no publica presupuesto base: su `importe_sin_iva` es el total del anuncio y no puede
  salir como tal. Si el expediente está también en PLACSP, se toma el de allí.
- Las reglas de los perfiles y la unión de anuncios siguen con el valor estimado.
- Al actualizar, lo que se sigue no avisa de un cambio de importe que no ha ocurrido.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from radar import avisos_cambios, consultas, db, enlaces
from radar.model import Licitacion

PERFIL = "p"


class Base(unittest.TestCase):
    def setUp(self):
        for memo in (consultas._MEMO, consultas._MEMO_FICHAS):
            memo.clear()
            self.addCleanup(memo.clear)
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.con = db.conectar(Path(self.dir.name) / "t.db")
        self.addCleanup(self.con.close)

    def alta(self, ide, *, perfil=PERFIL, **campos) -> int:
        base = dict(fuente="placsp:licitaciones", id_externo=ide, objeto=f"Objeto {ide}",
                    organo="Órgano", estado="publicada", fecha_publicacion="2026-12-01",
                    clave_grupo=f"g-{ide}")
        base.update(campos)
        db.guardar(self.con, Licitacion(**base))
        lic_id = self.con.execute("SELECT id FROM licitaciones WHERE id_externo = ?",
                                  (ide,)).fetchone()[0]
        if perfil:
            self.con.execute(
                "INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en)"
                " VALUES (?, ?, 3.0, 'm', ?)", (lic_id, perfil, db.ahora()))
        self.con.commit()
        return lic_id

    def bandeja(self, **filtros) -> list[dict]:
        return consultas.bandeja(self.con, solo_vivas=False, **filtros)["items"]


class TestTarjeta(Base):
    def test_manda_el_presupuesto_base_y_el_estimado_va_al_lado(self):
        self.alta("a", importe_sin_iva=68_050, valor_estimado=139_502.5)
        [it] = self.bandeja()
        self.assertEqual(it["importe_referencia"], 68_050)
        self.assertEqual(it["presupuesto_base"], 68_050)
        self.assertEqual(it["otro_importe"], {"etiqueta": "Valor estimado", "valor": 139_502.5})

    def test_si_las_dos_cifras_son_la_misma_no_se_repite(self):
        self.alta("a", importe_sin_iva=50_000, valor_estimado=50_000.4)
        self.assertIsNone(self.bandeja()[0]["otro_importe"])

    def test_sin_presupuesto_base_se_ensena_el_estimado(self):
        self.alta("a", valor_estimado=80_000)
        self.alta("b", importe_sin_iva=0, valor_estimado=90_000)
        for it, esperado in zip(sorted(self.bandeja(), key=lambda i: i["id"]), (80_000, 90_000)):
            self.assertEqual(it["importe_referencia"], esperado)
            self.assertIsNone(it["presupuesto_base"])
            self.assertIsNone(it["otro_importe"])

    def test_sin_ningun_importe(self):
        self.alta("a")
        self.assertIsNone(self.bandeja()[0]["importe_referencia"])

    def test_filtro_y_orden_usan_lo_que_se_ve(self):
        self.alta("a", importe_sin_iva=68_050, valor_estimado=139_502)
        self.alta("b", importe_sin_iva=100_000, valor_estimado=100_000)
        self.assertEqual([i["objeto"] for i in self.bandeja(importe_min=100_000)], ["Objeto b"])
        self.assertEqual([i["objeto"] for i in self.bandeja(importe_max=70_000)], ["Objeto a"])
        self.assertEqual([i["objeto"] for i in self.bandeja(orden="importe")],
                         ["Objeto b", "Objeto a"])

    def test_otras_licitaciones_igual(self):
        self.alta("a", perfil=None, importe_sin_iva=68_050, valor_estimado=139_502)
        self.alta("b", perfil=None, importe_sin_iva=100_000, valor_estimado=100_000)
        d = consultas.otras(self.con, orden="importe", solo_vivas=False)
        self.assertEqual([i["importe_referencia"] for i in d["items"]], [100_000, 68_050])
        self.assertEqual(d["items"][1]["otro_importe"]["valor"], 139_502)
        d = consultas.otras(self.con, importe_min=100_000, solo_vivas=False)
        self.assertEqual([i["objeto"] for i in d["items"]], ["Objeto b"])

    def test_lo_que_se_exporta(self):
        self.alta("a", importe_sin_iva=68_050, valor_estimado=139_502.5)
        columnas, [fila] = consultas.para_csv(self.con, solo_vivas=False)
        self.assertEqual(fila[columnas.index("importe_referencia")], 68_050)
        self.assertEqual(fila[columnas.index("valor_estimado")], 139_502.5)
        titulos = [c.titulo for c in consultas._columnas_bandeja_excel()]
        excel = consultas._fila_bandeja_excel(self.bandeja()[0])
        self.assertEqual(len(titulos), len(excel))
        self.assertEqual(excel[titulos.index("Importe (€)")], 68_050)
        self.assertEqual(excel[titulos.index("Valor estimado (€)")], 139_502.5)

    def test_el_pliego_enlazado_a_una_consulta(self):
        lic = self.alta("a", importe_sin_iva=68_050, valor_estimado=139_502)
        self.assertEqual(enlaces._resumen(self.con, lic)["importe"], 68_050)


class TestTed(Base):
    def test_su_total_no_es_un_presupuesto_base(self):
        self.alta("t", fuente="ted", importe_sin_iva=84_700, valor_estimado=128_000)
        [it] = self.bandeja()
        self.assertIsNone(it["presupuesto_base"])
        self.assertEqual(it["importe_referencia"], 128_000)

    def test_toma_el_del_mismo_expediente_en_placsp(self):
        self.alta("p", clave_grupo="g", importe_sin_iva=119_730, valor_estimado=622_596,
                  fecha_publicacion="2026-11-01")
        self.alta("lote", clave_grupo="g", importe_sin_iva=20_000, valor_estimado=40_000,
                  fecha_publicacion="2026-11-02")
        self.alta("t", clave_grupo="g", fuente="ted", importe_sin_iva=84_700,
                  fecha_publicacion="2026-12-01")
        [it] = self.bandeja()
        self.assertEqual(it["fuente"], "ted", "la tarjeta es el anuncio más reciente")
        self.assertEqual(it["importe_referencia"], 119_730)
        self.assertEqual(it["otro_importe"], {"etiqueta": "Importe en TED", "valor": 84_700})
        self.assertEqual(len(self.bandeja(importe_min=119_000)), 1)
        self.assertEqual(self.bandeja(importe_min=120_000), [])


class TestLoQueNoCambia(Base):
    def test_las_reglas_siguen_con_el_valor_estimado(self):
        lic = Licitacion(fuente="placsp:licitaciones", id_externo="x",
                         importe_sin_iva=8_000, valor_estimado=16_000)
        self.assertEqual(lic.importe_referencia, 16_000)


class TestAvisos(Base):
    def seguir(self, lic_id):
        db.fijar_revision(self.con, lic_id, estado="siguiendo")
        avisos_cambios.reconocer(self.con, lic_id)

    def tipos(self):
        return [c["tipo"] for p in avisos_cambios.pendientes(self.con) for c in p["cambios"]]

    def test_al_actualizar_no_avisa_de_un_cambio_que_no_ha_habido(self):
        self.seguir(self.alta("a", importe_sin_iva=68_050, valor_estimado=139_502.5))
        # Como lo dejó la 2.18.0: la foto con el valor estimado y sin la marca.
        self.con.execute("UPDATE avisos_cambios SET importe = 139502.5")
        self.con.execute("DELETE FROM preferencias WHERE clave = ?",
                         (avisos_cambios.CLAVE_IMPORTE,))
        avisos_cambios.preparar(self.con)
        self.assertEqual(self.tipos(), [])
        self.assertEqual(self.con.execute("SELECT importe FROM avisos_cambios").fetchone()[0],
                         68_050)

    def test_despues_un_cambio_de_presupuesto_si_avisa(self):
        self.seguir(self.alta("a", importe_sin_iva=68_050, valor_estimado=139_502))
        avisos_cambios.preparar(self.con)
        self.con.execute("UPDATE licitaciones SET importe_sin_iva = 75000")
        avisos_cambios.preparar(self.con)
        [p] = avisos_cambios.pendientes(self.con)
        self.assertEqual(p["cambios"], [
            {"tipo": "importe_cambiado", "antes": 68_050, "ahora": 75_000}])

    def test_el_anuncio_de_ted_posterior_no_es_un_cambio(self):
        self.seguir(self.alta("a", clave_grupo="g", importe_sin_iva=342_750,
                              valor_estimado=685_500))
        self.alta("t", clave_grupo="g", fuente="ted", valor_estimado=685_500,
                  fecha_publicacion="2026-12-10")
        self.assertNotIn("importe_cambiado", self.tipos())


if __name__ == "__main__":
    unittest.main()
