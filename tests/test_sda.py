"""Sistemas dinámicos de adquisición: ni concursos ni plazos de 543 días.

Un SDA es una lista abierta de proveedores: PLACSP publica hasta cuándo admite
adhesiones en el mismo campo que el fin de plazo, y la Bandeja lo enseñaba como un
concurso que cierra dentro de año y medio. Lo que se protege:

- Se reconoce por el código de PLACSP y, si no lo hay, por el título, pero no los
  contratos basados en un SDA, que lo nombran y tienen un plazo de verdad.
- La marca se extiende a todo el expediente (los lotes de Cataluña y el anuncio de TED
  del SDA de Ter-Llobregat no dicen «SDA» en el título).
- El filtro «Solo SDA vigentes» / «Sin SDA».
"""

from __future__ import annotations

import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

from radar import consultas, db
from radar.model import Licitacion, parece_sda
from radar.sources.placsp import parsear_atom

FIXTURES = Path(__file__).parent / "fixtures"


def dia(desplazamiento: int) -> str:
    return (date.today() + timedelta(days=desplazamiento)).isoformat() + "T12:00:00"


class TestTitulo(unittest.TestCase):
    def test_lo_que_es_un_sda(self):
        for titulo in (
            "SDA de productos, servicios y tecnologías habilitadoras digitales",
            "Establecimiento de un Sistema Dinámico de Adquisición para formación",
            "Tramitación y ejecución del Sistema Dinámico de Adquisición para la "
            "homologación de proveedores … necesidades formativas específicas y su "
            "contratación derivada",
            "Sistema dinàmic d’adquisició per la contractació dels serveis de selecció",
            "2025/14 - Sistema dinámico de adquisición de seguros",
        ):
            with self.subTest(titulo=titulo):
                self.assertTrue(parece_sda(titulo))

    def test_lo_que_es_un_contrato_basado(self):
        for titulo in (
            "Contrato derivado del SDA-003/2025 de servicios de formación en ciberseguridad",
            "Contrato específico SDA material instrumentación",
            "Gestión e impartición de la acción formativa mediante el sistema dinámico de "
            "adquisiciones de Acosol",
            "Suministro de sillas (SDA Suministros, categoría 6ª)",
            "SDA Servicios (Categoría 2ª): Trabajos de impresión y copistería",
            "sda 0332/2026 Contratación específica, en el marco del sistema dinámico",
            "Formación en ciberseguridad",
        ):
            with self.subTest(titulo=titulo):
                self.assertFalse(parece_sda(titulo))

    def test_las_minusculas_no_son_la_sigla(self):
        self.assertFalse(parece_sda("sda de algo"))

    def test_el_procedimiento_basado_manda(self):
        self.assertFalse(parece_sda("SDA de servicios", "Basado en sistema dinámico"))

    def test_con_poco_margen_no_basta_el_titulo(self):
        """Un SDA admite solicitudes durante años; un contrato basado, unas semanas."""
        self.assertFalse(parece_sda("SDA de servicios TIC", None,
                                    "2026-11-01T00:00:00", "2026-11-20T00:00:00"))
        self.assertTrue(parece_sda("SDA de servicios TIC", None,
                                   "2026-11-01T00:00:00", "2029-11-20T00:00:00"))


class TestPlacsp(unittest.TestCase):
    def test_el_codigo_de_sistema_de_contratacion(self):
        datos = (FIXTURES / "placsp_muestra.atom").read_text(encoding="utf-8")
        lics, _, _ = parsear_atom(datos.encode("utf-8"), "licitaciones")
        self.assertTrue(all(lic.sda is None for lic in lics), "0 no dice nada")
        marca = 'ContractingSystemTypeCode-2.08.gc">'
        dos = datos.replace(marca + "0<", marca + "2<", 1)
        cuatro = datos.replace(marca + "0<", marca + "4<", 1)
        self.assertIs(parsear_atom(dos.encode("utf-8"), "licitaciones")[0][0].sda, True)
        self.assertIs(parsear_atom(cuatro.encode("utf-8"), "licitaciones")[0][0].sda, False)


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.con = db.conectar(Path(self.dir.name) / "t.db")
        self.addCleanup(self.con.close)

    def alta(self, ide, objeto, *, grupo, limite=600, publicada=-20, perfil=True,
             **extra) -> int:
        db.guardar(self.con, Licitacion(
            fuente=extra.pop("fuente", "prueba"), id_externo=ide, objeto=objeto,
            organo="Ens d'Abastament", fecha_publicacion=dia(publicada), estado="publicada",
            fecha_limite_presentacion=dia(limite), clave_grupo=grupo, **extra))
        lic_id = self.con.execute(
            "SELECT id FROM licitaciones WHERE id_externo = ?", (ide,)).fetchone()[0]
        if perfil:
            self.con.execute(
                """INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en)
                   VALUES (?, 'Formación', 3.0, 'prueba', ?)""", (lic_id, db.ahora()))
        self.con.commit()
        return lic_id

    def sda(self, lic_id):
        return self.con.execute("SELECT sda FROM licitaciones WHERE id = ?",
                                (lic_id,)).fetchone()[0]


class TestExpediente(Base):
    def test_se_guarda_y_se_extiende_al_expediente(self):
        placsp = self.alta("p", "Sistema Dinámico de Adquisición para la homologación",
                           grupo="atl")
        lote = self.alta("c", "Homologació de proveïdors pel servei de formació",
                         grupo="atl", fuente="catalunya")
        otro = self.alta("o", "Homologación de proveedores", grupo="otro")
        self.assertEqual(self.sda(placsp), 1)
        self.assertIsNone(self.sda(lote))
        self.assertEqual(db.propagar_sda(self.con), 1)
        self.assertEqual(self.sda(lote), 1)
        self.assertIsNone(self.sda(otro))

    def test_un_no_de_la_fuente_no_se_pisa(self):
        self.alta("p", "SDA de servicios TIC", grupo="g")
        basado = self.alta("b", "Servicio de soporte", grupo="g", sda=False)
        db.propagar_sda(self.con)
        self.assertEqual(self.sda(basado), 0)

    def test_volver_a_verla_igual_no_borra_la_marca_del_expediente(self):
        self.alta("p", "SDA de servicios TIC", grupo="g")
        lote = self.alta("c", "Homologació de proveïdors", grupo="g")
        db.propagar_sda(self.con)
        self.alta("c", "Homologació de proveïdors", grupo="g", perfil=False)
        self.assertEqual(self.sda(lote), 1)

    def test_la_migracion_marca_lo_ya_guardado(self):
        lic_id = self.alta("p", "SDA de servicios TIC", grupo="g")
        self.con.execute("UPDATE licitaciones SET sda = NULL")
        self.assertEqual(db.marcar_sda(self.con), 1)
        self.assertEqual(self.sda(lic_id), 1)


class TestFiltro(Base):
    def setUp(self):
        super().setUp()
        self.vigente = self.alta("v", "SDA de servicios TIC", grupo="v")
        self.vencido = self.alta("x", "SDA de servicios TIC", grupo="x", limite=-5,
                                 publicada=-800)
        self.concurso = self.alta("n", "Formación en ciberseguridad", grupo="n", limite=20)

    def ids(self, **filtros):
        return {it["id"] for it in consultas.bandeja(self.con, solo_vivas=False,
                                                     **filtros)["items"]}

    def test_solo_sda_vigentes(self):
        self.assertEqual(self.ids(sda="vigentes"), {self.vigente})

    def test_sin_sda(self):
        self.assertEqual(self.ids(sda="sin"), {self.concurso})

    def test_la_tarjeta_sabe_que_es_un_sda(self):
        [it] = consultas.bandeja(self.con, sda="vigentes")["items"]
        self.assertEqual(it["sda"], 1)

    def test_un_valor_raro_se_rechaza(self):
        with self.assertRaises(ValueError):
            self.ids(sda="todos")


if __name__ == "__main__":
    unittest.main()
