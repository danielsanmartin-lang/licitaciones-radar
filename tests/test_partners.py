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
- Que la empresa se reconozca en todos los ámbitos, aunque en cada uno se titule con otra
  de sus razones sociales, y que desde cualquiera se pueda desmarcar.
"""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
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


class TestConQuePartnerIr(Base):
    """Los partners que ya trabajan con un organismo, y con qué contratos."""

    def setUp(self):
        super().setUp()
        consultas._MEMO_PARTNERS.clear()
        self.addCleanup(consultas._MEMO_PARTNERS.clear)
        for sql in db.INDICES_DIFERIDOS:
            self.con.execute(sql)
        self.con.commit()
        consultas.fijar_partner(self.con, TRC, True)

    def ganado(self, ide, organo, nif, *, fin=100, adjudicatario=TRC, clave=None):
        db.guardar(self.con, Licitacion(
            fuente="prueba", id_externo=ide, objeto=f"Contrato {ide}", organo=organo,
            nif_organo=nif, estado="adjudicada", fecha_publicacion=dia(-90) + "T10:00:00",
            fecha_adjudicacion=dia(-60), fecha_fin_prevista=dia(fin),
            clave_grupo=clave or f"g-{ide}", adjudicatario=adjudicatario,
            importe_adjudicacion=5_000.0))
        self.con.commit()

    def test_cuenta_lo_del_organo_y_lo_de_la_misma_entidad(self):
        """También lo que no casa con ningún perfil: da igual de qué fuera el contrato."""
        self.ganado("a", "Alcaldía de Vigo", "P3605700H")
        self.ganado("b", "Junta de Gobierno de Vigo", "P3605700H", fin=-5)
        self.ganado("c", "Alcaldía de Lugo", "P2702800J")
        [p] = consultas.partners_del_organo(self.con, "Alcaldía de Vigo", "P3605700H")
        self.assertEqual((p["partner"], p["contratos"], p["aqui"], p["vigentes"]),
                         (TRC, 2, 1, 1))
        self.assertEqual({c["objeto"] for c in p["items"]}, {"Contrato a", "Contrato b"})

    def test_un_nif_de_relleno_no_junta_organismos(self):
        self.ganado("a", "Alcaldía de Vigo", "0")
        self.assertEqual(consultas.partners_del_organo(self.con, "Alcaldía de Lugo", "0"), [])

    def test_un_expediente_cuenta_una_vez_y_el_que_se_mira_ninguna(self):
        self.ganado("a", "Alcaldía de Vigo", "P3605700H", clave="g")
        self.ganado("a2", "Alcaldía de Vigo", "P3605700H", clave="g")
        [p] = consultas.partners_del_organo(self.con, "Alcaldía de Vigo")
        self.assertEqual(p["contratos"], 1)
        self.assertEqual(consultas.partners_del_organo(self.con, "Alcaldía de Vigo",
                                                       excluir="g"), [])

    def test_varios_partners_en_una_ute(self):
        consultas.fijar_partner(self.con, "Grupalia SL", True)
        self.ganado("u", "Alcaldía de Vigo", "P3605700H", adjudicatario=UTE_TRC)
        self.assertEqual({p["partner"] for p in consultas.partners_del_organo(
            self.con, "Alcaldía de Vigo")}, {TRC, "Grupalia SL"})

    def test_la_tarjeta_lleva_cuantos_y_no_la_lista(self):
        self.ganado("a", "Alcaldía de Vigo", "P3605700H")
        items = [{"id": 0, "organo": "Alcaldía de Vigo", "nif_organo": "P3605700H"},
                 {"id": 0, "organo": "Alcaldía de Lugo", "nif_organo": None}]
        consultas.anotar_partners_organo(self.con, items)
        self.assertEqual([len(i["partners_organo"]) for i in items], [1, 0])
        self.assertNotIn("items", items[0]["partners_organo"][0])

    def test_sin_el_indice_no_se_sabe_y_sin_partners_no_hay(self):
        self.con.execute(f"DROP INDEX {db.INDICE_ADJUDICATARIO}")
        self.assertIsNone(consultas.partners_del_organo(self.con, "Órgano"))
        consultas.fijar_partner(self.con, TRC, False)
        self.assertEqual(consultas.partners_del_organo(self.con, "Órgano"), [])

    def test_sociedad_unipersonal_es_la_misma_empresa(self):
        partners = [(consultas.normalizar_empresa(TRC), TRC)]
        for nombre in ("TRC INFORMATICA, S.L. (Sociedad Unipersonal)",
                       "TRC INFORMATICA SOCIEDAD UNIPERSONAL", "TRC INFORMATICA, S.L.U."):
            with self.subTest(nombre):
                self.assertEqual(consultas.partner_de(nombre, partners), TRC)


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

    # La misma empresa en dos ámbitos: en «p» solo sale con su nombre de siempre; en «q»,
    # además, con uno más largo que comparte su NIF y que se queda con el título. En «r»
    # solo sale el largo.
    CORTO, LARGO, NIF = "ACME, S.A.", "ACME, S.A. (Otra Sau-Empresa Extinguida)", "A12345678"

    def acme_en_varios_ambitos(self):
        for ide, nombre, perfiles in (("c1", self.CORTO, "pq"), ("c2", self.CORTO, "pq"),
                                      ("l1", self.LARGO, "qr")):
            db.guardar(self.con, Licitacion(
                fuente="prueba", id_externo=ide, objeto=f"Objeto {ide}", organo="Órgano",
                estado="adjudicada", fecha_publicacion=dia(-200) + "T10:00:00",
                fecha_adjudicacion=dia(-150), clave_grupo=f"g-{ide}", adjudicatario=nombre,
                nif_adjudicatario=self.NIF, importe_adjudicacion=10_000.0))
            for perfil in perfiles:
                self.con.execute(
                    "INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en)"
                    " SELECT id, ?, 3.0, 'm', ? FROM licitaciones WHERE id_externo = ?",
                    (perfil, db.ahora(), ide))
        for sql in db.INDICES_DIFERIDOS:
            self.con.execute(sql)
        self.con.commit()

    def ficha(self, nombre, perfil):
        codigo, d = self.pedir("/api/competidor?" + urllib.parse.urlencode(
            {"empresa": nombre, "perfil": perfil}))
        self.assertEqual(codigo, 200)
        return d

    def fila(self, perfil):
        return next(e for e in self.pedir(f"/api/adjudicatarios?perfil={perfil}")[1]["items"]
                    if e["empresa"].startswith("ACME"))

    # (ruta, el campo que dice si está marcada, el cuerpo sin él, cómo se listan)
    MARCAS = (("/api/partners", "partner", {}, "items"),
              ("/api/favoritos", "favorito", {"tipo": "empresa"}, "empresa"))

    def test_se_reconoce_en_todos_los_ambitos_aunque_cambie_el_titulo(self):
        self.acme_en_varios_ambitos()
        self.assertEqual([self.ficha(self.CORTO, "p")["empresa"],
                          self.ficha(self.CORTO, "q")["empresa"]], [self.CORTO, self.LARGO])
        for ruta, campo, cuerpo, lista in self.MARCAS:
            # Marcada con cualquiera de los dos nombres: con el largo hay bases ya guardadas.
            for guardado in (self.CORTO, self.LARGO):
                with self.subTest(campo, guardado=guardado):
                    self.pedir(ruta, {**cuerpo, "nombre": guardado, campo: True})
                    for nombre, perfil in ((self.CORTO, "p"), (self.CORTO, "q"),
                                           (self.LARGO, "q"), (self.LARGO, "r")):
                        self.assertTrue(self.ficha(nombre, perfil)[campo], (nombre, perfil))
                    for perfil in "pqr":
                        self.assertTrue(self.fila(perfil)[campo], perfil)
                    # Y se quita desde el ámbito donde se titula de la otra forma.
                    d = self.ficha(guardado, "q" if guardado == self.CORTO else "r")
                    r = self.pedir(ruta, {**cuerpo, "nombre": d["nombre_marca"], campo: False,
                                          "claves": d[f"{campo}_claves"]})[1]
                    self.assertEqual(r[lista], [])
                    self.assertFalse(self.ficha(self.CORTO, "q")[campo])

    def test_marcada_desde_cualquier_ambito_se_guarda_con_su_nombre_de_siempre(self):
        """Con el largo, las tarjetas de casi todos sus contratos se quedaban sin etiqueta y
        su ficha no existía fuera del ámbito donde se marcó."""
        self.acme_en_varios_ambitos()
        self.assertEqual(self.ficha(self.LARGO, "q")["nombre_marca"], self.CORTO)
        self.assertEqual(self.fila("q")["nombre_marca"], self.CORTO)

    def test_la_ute_publicada_con_el_nif_de_una_socia_no_es_la_socia(self):
        self.acme_en_varios_ambitos()
        lic = self.alta("ute-acme", adjudicatario="UTE ACME - GRUPALIA", fin=10)
        self.con.execute("UPDATE licitaciones SET nif_adjudicatario = ? WHERE id = ?",
                         (self.NIF, lic))
        self.con.execute("UPDATE matches SET perfil = 's' WHERE licitacion_id = ?", (lic,))
        self.con.commit()
        self.pedir("/api/partners", {"nombre": self.CORTO, "partner": True})
        self.assertFalse(self.ficha("UTE ACME - GRUPALIA", "s")["partner"])

    def test_el_endpoint_valida(self):
        for claves in ("acme", [1]):
            self.assertEqual(self.pedir("/api/partners", {
                "nombre": TRC, "partner": False, "claves": claves})[0], 400)
            self.assertEqual(self.pedir("/api/favoritos", {
                "tipo": "empresa", "nombre": TRC, "favorito": False, "claves": claves})[0], 400)
        self.assertEqual(self.pedir("/api/partners", {"nombre": TRC, "partner": "sí"})[0], 400)
        self.assertEqual(self.pedir("/api/partners", {"nombre": " ", "partner": True})[0], 400)


if __name__ == "__main__":
    unittest.main()
