"""Partners: empresas marcadas a mano, con su etiqueta en las tarjetas y sus filtros.

Lo que se protege:

- Que un partner se reconozca con cualquiera de sus razones sociales y dentro de una UTE
  («UTE TRC INFORMATICA - GRUPALIA»), pero no por media palabra: «TRC» no es «TRC BAT».
- Que la etiqueta llegue a las tarjetas de la Bandeja y de Vencimientos, y que el filtro
  de cada una deje solo lo de partners, con el contador cuadrando con la lista.
- Que el endpoint valide, y que la lista de Adjudicatarios distinga a la empresa marcada
  (su botón la desmarca) de la UTE que la lleva dentro (solo la etiqueta).
- Que la empresa se enseñe con su razón social y no con la de una UTE que comparte su NIF:
  al marcarla como partner se guardaba la UTE.
"""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import date, timedelta
from pathlib import Path

from radar import consultas, db, server
from radar.model import Licitacion

TRC = "TRC INFORMATICA, S.L."
UTE_TRC = "UTE TRC INFORMATICA SL - GRUPALIA SL"


def dia(desplazamiento: int) -> str:
    return (date.today() + timedelta(days=desplazamiento)).isoformat()


class TestReconocer(unittest.TestCase):
    PARTNERS = [(consultas.normalizar_empresa(TRC), "Trc Informatica SL")]

    def test_con_cualquier_razon_social_y_dentro_de_una_ute(self):
        for nombre in ("Trc Informática, S.L.", "TRC INFORMATICA SL", UTE_TRC,
                       "OTRA SA · TRC INFORMATICA, S.L."):
            self.assertEqual(consultas.partner_de(nombre, self.PARTNERS), "Trc Informatica SL",
                             nombre)

    def test_no_por_media_palabra(self):
        for nombre in ("TRC BAT, S.L.", "Electrc Informatica SL", "Informatica TRC SL", None, ""):
            self.assertIsNone(consultas.partner_de(nombre, self.PARTNERS), nombre)
        self.assertIsNone(consultas.partner_de(TRC, []))

    def test_el_nombre_de_la_empresa_no_es_el_de_su_ute(self):
        variantes = ["UTE Telefonica Soluciones Informatica y Comunicaciones España SAU - Indra",
                     "Telefónica Soluciones de Informática y Comunicaciones de España, S.A.U."]
        self.assertEqual(consultas.nombre_de_empresa(variantes), variantes[1])
        # Si solo hay UTE, la UTE: algo hay que enseñar.
        self.assertEqual(consultas.nombre_de_empresa([UTE_TRC]), UTE_TRC)


class Base(unittest.TestCase):
    def setUp(self):
        for memo in (consultas._MEMO, consultas._MEMO_FICHAS):
            memo.clear()
            self.addCleanup(memo.clear)
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.bd = Path(self.dir.name) / "t.db"
        self.con = db.conectar(self.bd)
        self.addCleanup(self.con.close)
        self.alta("trc", adjudicatario=TRC, fin=60)
        self.alta("ute", adjudicatario=UTE_TRC, fin=90)
        self.alta("bat", adjudicatario="TRC BAT, S.L.", fin=30)
        self.alta("otra", adjudicatario="Otra Empresa SA", fin=45)

    def alta(self, ide, *, adjudicatario, fin) -> int:
        db.guardar(self.con, Licitacion(
            fuente="prueba", id_externo=ide, objeto=f"Objeto {ide}", organo="Órgano",
            estado="adjudicada", fecha_publicacion=dia(-200) + "T10:00:00",
            fecha_adjudicacion=dia(-150), fecha_fin_prevista=dia(fin), clave_grupo=f"g-{ide}",
            adjudicatario=adjudicatario, importe_adjudicacion=10_000.0))
        lic_id = self.con.execute(
            "SELECT id FROM licitaciones WHERE id_externo = ?", (ide,)).fetchone()[0]
        self.con.execute(
            "INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en)"
            " VALUES (?, 'p', 3.0, 'm', ?)", (lic_id, db.ahora()))
        self.con.commit()
        return lic_id


class TestPartners(Base):
    def test_marcar_y_desmarcar_con_cualquier_variante(self):
        self.assertEqual(consultas.fijar_partner(self.con, "Trc Informática SL", True),
                         [{"nombre": "Trc Informática SL", "clave": "trc informatica"}])
        # Con otra variante no se duplica: se renombra.
        self.assertEqual(len(consultas.fijar_partner(self.con, TRC, True)), 1)
        self.assertEqual(consultas.fijar_partner(self.con, "trc informatica s.l.u.", False), [])
        with self.assertRaises(ValueError):
            consultas.fijar_partner(self.con, "  ", True)

    def test_la_bandeja_lleva_la_etiqueta_y_filtra(self):
        consultas.fijar_partner(self.con, TRC, True)
        todos = consultas.bandeja(self.con, solo_vivas=False)["items"]
        etiquetas = {it["objeto"]: it["partner"] for it in todos}
        self.assertEqual(etiquetas, {"Objeto trc": TRC, "Objeto ute": TRC,
                                     "Objeto bat": None, "Objeto otra": None})
        filtros = dict(solo_vivas=False, partner=True)
        r = consultas.bandeja(self.con, **filtros)
        self.assertEqual(sorted(it["objeto"] for it in r["items"]),
                         ["Objeto trc", "Objeto ute"])
        self.assertEqual(r["total"], consultas.contar(self.con, **filtros))

    def test_sin_partners_el_filtro_no_deja_nada(self):
        r = consultas.bandeja(self.con, solo_vivas=False, partner=True)
        self.assertEqual((r["total"], r["items"]), (0, []))

    def test_vencimientos_lleva_la_etiqueta_y_filtra(self):
        consultas.fijar_partner(self.con, TRC, True)
        v = consultas.vencimientos(self.con, meses=6)
        self.assertEqual({it["objeto"]: it["partner"] for it in v["items"]},
                         {"Objeto trc": TRC, "Objeto ute": TRC,
                          "Objeto bat": None, "Objeto otra": None})
        v = consultas.vencimientos(self.con, meses=6, solo_partners=True)
        self.assertEqual(sorted(it["objeto"] for it in v["items"]), ["Objeto trc", "Objeto ute"])
        # El calendario de renovaciones es la foto del ámbito entero, como con `q`.
        self.assertEqual(v["por_mes"],
                         consultas.vencimientos(self.con, meses=6)["por_mes"])


class TestPorHttp(Base):
    def setUp(self):
        super().setUp()
        self.servidor = server.arrancar(0, self.bd)
        self.puerto = self.servidor.server_address[1]
        threading.Thread(target=self.servidor.serve_forever, daemon=True).start()
        self.addCleanup(self.servidor.server_close)
        self.addCleanup(self.servidor.shutdown)

    def pedir(self, ruta, cuerpo=None):
        datos = None if cuerpo is None else json.dumps(cuerpo).encode()
        peticion = urllib.request.Request(
            f"http://127.0.0.1:{self.puerto}{ruta}", data=datos,
            headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(peticion, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as exc:
            with exc:
                return exc.code, json.loads(exc.read())

    def test_marcar_por_http_y_lo_que_dicen_la_lista_y_la_ficha(self):
        self.assertEqual(self.pedir("/api/partners"), (200, {"items": []}))
        codigo, d = self.pedir("/api/partners", {"nombre": TRC, "partner": True})
        self.assertEqual((codigo, [p["nombre"] for p in d["items"]]), (200, [TRC]))

        filas = {e["empresa"]: e for e in self.pedir("/api/adjudicatarios")[1]["items"]}
        self.assertEqual((filas[TRC]["partner"], filas[TRC]["con_partner"]), (True, TRC))
        self.assertEqual((filas[UTE_TRC]["partner"], filas[UTE_TRC]["con_partner"]),
                         (False, TRC))
        self.assertEqual(filas["TRC BAT, S.L."]["con_partner"], None)

        codigo, ficha = self.pedir("/api/competidor?empresa=Trc%20Informatica%20SL")
        self.assertEqual((codigo, ficha["partner"]), (200, True))
        codigo, ficha = self.pedir("/api/competidor?empresa=TRC%20BAT%2C%20S.L.")
        self.assertEqual((codigo, ficha["partner"]), (200, False))

        codigo, d = self.pedir("/api/bandeja?vivas=0&partner=1")
        self.assertEqual((codigo, d["total"]), (200, 2))
        codigo, d = self.pedir("/api/vencimientos?meses=6&partners=1")
        self.assertEqual((codigo, len(d["items"])), (200, 2))

    def test_el_endpoint_valida(self):
        self.assertEqual(self.pedir("/api/partners", {"nombre": TRC, "partner": "sí"})[0], 400)
        self.assertEqual(self.pedir("/api/partners", {"nombre": " ", "partner": True})[0], 400)


if __name__ == "__main__":
    unittest.main()
