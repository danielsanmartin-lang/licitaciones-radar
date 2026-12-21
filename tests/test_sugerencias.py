"""Los términos que quizá faltan (`radar.sugerencias`)."""

import tempfile
import unittest
from pathlib import Path

from radar import categorias, db, matching, sugerencias
from radar.matching import Perfil
from radar.model import Licitacion


class TestSugerir(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.con = db.conectar(Path(tmp.name) / "s.db")
        self.addCleanup(self.con.close)
        self.n = 0

    def perfil(self, **kw):
        base = dict(nombre="Correo", terminos_fuertes=["proteccion del correo electronico"],
                    terminos_debiles=["correo electronico"], contexto_requerido=["phishing"],
                    excluir=["servicio postal"], importe_minimo=10000)
        return Perfil(**{**base, **kw})

    def mete(self, objeto, importe=50000, **kw):
        self.n += 1
        db.guardar(self.con, Licitacion(
            fuente="placsp:licitaciones", id_externo=str(self.n), expediente=f"E{self.n}",
            organo=f"Órgano {self.n}", objeto=objeto, valor_estimado=importe, cpv="48730000",
            estado="publicada", fecha_publicacion=f"2026-01-{self.n % 28 + 1:02d}", **kw))
        self.con.commit()
        return self.con.execute("SELECT MAX(id) FROM licitaciones").fetchone()[0]

    def sugerir(self, *perfiles):
        perfiles = list(perfiles) or [self.perfil()]
        matching.reevaluar(self.con, perfiles)
        r = sugerencias.sugerir(self.con, perfiles)
        return r[0]["sugerencias"] if r else []

    def test_las_variantes_salen_juntas_y_con_la_cifra_de_verdad(self):
        self.mete("Protección del correo electrónico corporativo")
        self.mete("Licencias de protección de correo")
        self.mete("Sistema de protección para el correo electrónico de las Cortes")
        self.mete("Protección de correo", importe=3000)             # bajo el mínimo
        self.mete("Protección de correo en el servicio postal")     # excluida
        [s] = self.sugerir()
        self.assertEqual(s["tipo"], "variante")
        self.assertEqual(s["origen"], "proteccion del correo electronico")
        self.assertEqual(set(s["terminos"]), {"proteccion de correo", "proteccion para el correo"})
        self.assertEqual(s["entran"], 2)
        self.assertEqual(len(s["ejemplos"]), 2)

    def test_dos_cosas_unidas_por_y_no_son_una_variante(self):
        self.mete("Protección del correo electrónico")
        self.mete("Protección y correo")
        self.mete("Protecció de fitxers i correo")
        self.assertEqual(self.sugerir(), [])

    def test_la_pareja_es_con_la_palabra_de_la_que_va_el_perfil(self):
        p = self.perfil(terminos_fuertes=["proteccion del correo electronico",
                                          "proteccion avanzada de correo"])
        self.assertEqual(list(sugerencias._familias(p)), [("proteccion", "correo")])

    def test_añadir_lo_sugerido_trae_exactamente_lo_prometido(self):
        self.mete("Protección del correo electrónico")
        for i in range(4):
            self.mete(f"Protección avanzada de correo {i}")
        [s] = self.sugerir()
        p = self.perfil()
        p.terminos_fuertes = [*p.terminos_fuertes, *s["terminos"]]
        self.assertEqual(matching.previsualizar(self.con, [p.preparar()])["entran"], s["entran"])

    def test_una_marca_que_acompaña_a_lo_que_entra(self):
        for i in range(3):
            self.mete(f"Protección del correo electrónico Proofpoint {i}")
        self.mete("Renovación Proofpoint para el correo electrónico")
        self.mete("Suscripción Proofpoint de correo electrónico")
        s = [s for s in self.sugerir() if s["terminos"] == ["proofpoint"]]
        self.assertEqual(len(s), 1)
        self.assertEqual((s[0]["tipo"], s[0]["dentro"], s[0]["entran"]), ("afin", 3, 2))

    def test_lo_que_no_habla_del_tema_no_se_propone(self):
        for i in range(3):
            self.mete(f"Protección del correo electrónico con gateway {i}")
        for i in range(3):
            self.mete(f"Codificadores de vídeo con gateway {i}")
        self.assertEqual(self.sugerir(), [])

    def test_no_aprende_de_los_terminos_ambiguos(self):
        for i in range(3):
            self.mete(f"Correo electrónico contra phishing con cafetería {i}")
        for i in range(2):
            self.mete(f"Correo electrónico y cafetería {i}")
        self.assertEqual(self.sugerir(), [])

    def test_lo_descartado_y_lo_que_no_sirve_no_vuelven(self):
        self.mete("Protección del correo electrónico")
        fuera = self.mete("Licencias de protección de correo")
        self.assertEqual(len(self.sugerir()), 1)
        sugerencias.descartar(self.con, "Correo", ["proteccion de correo"])
        self.assertEqual(self.sugerir(), [])
        self.con.execute("DELETE FROM preferencias WHERE clave = ?",
                         (sugerencias.CLAVE_DESCARTADAS,))
        db.fijar_revision(self.con, fuera, estado="descartado",
                          motivo_descarte="fuera de nicho")
        self.assertEqual(self.sugerir(), [])

    def test_un_perfil_desactivado_no_recibe_nada(self):
        self.mete("Protección del correo electrónico")
        self.mete("Protección de correo")
        self.assertEqual(self.sugerir(self.perfil(activo=False),
                                      self.perfil(nombre="Otro", terminos_fuertes=["dmarc"])), [])

    def test_lo_que_no_es_it_no_cuenta(self):
        self.mete("Protección del correo electrónico")
        i = self.mete("Protección de correo")
        self.sugerir()
        self.con.execute("DELETE FROM categorias WHERE licitacion_id = ?", (i,))
        self.con.execute("INSERT INTO categorias VALUES (?, ?)", (i, categorias.RESTO))
        self.assertEqual(sugerencias.sugerir(self.con, [self.perfil()]), [])


if __name__ == "__main__":
    unittest.main()
