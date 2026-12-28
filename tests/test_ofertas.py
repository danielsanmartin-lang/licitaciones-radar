"""Qué pasó con lo que presentaste: con quién, por cuánto, y quién ganó.

Lo que se protege:

- El resultado sale de la adjudicación si se sabe con quién se fue, y lo que marca una
  persona manda siempre.
- Es del expediente y no del anuncio: sigue ahí cuando llega el de TED o cambia la clave.
- «Dónde te ha ganado» no cuenta como perdida la que ganaste yendo con esa empresa.
"""

from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request

from radar import consultas, db, server
from radar.consultas._ofertas import _leer_importe
from tests.test_bandeja_siguiendo import Base


class TestImporte(unittest.TestCase):
    def test_como_se_escribe_aqui(self):
        for texto, esperado in (("135.000 €", 135000), ("135.000,50", 135000.5),
                                ("1.250.000", 1250000), ("135000", 135000), ("135.5", 135.5),
                                (12.5, 12.5), ("", None), ("  ", None), (None, None), ("0", None)):
            with self.subTest(texto=texto):
                self.assertEqual(_leer_importe(texto), esperado)

    def test_lo_que_no_es_un_importe_se_rechaza(self):
        for texto in ("doce mil", "-5", "12.00.0", "1e9", "1e400", float("nan"), float("inf")):
            with self.subTest(texto=texto), self.assertRaises(ValueError):
                _leer_importe(texto)


class TestResultado(Base):
    def presentada(self, ide="a", ganador=None, importe=None, **extra) -> int:
        return self.alta(ide, limite=-10, revision="presentada", adjudicatario=ganador,
                         importe_adjudicacion=importe,
                         fecha_adjudicacion="2026-12-01" if ganador else None,
                         estado="adjudicada" if ganador else extra.pop("estado", "publicada"),
                         **extra)

    def test_sin_adjudicar_no_hay_resultado(self):
        o = consultas.fijar_oferta(self.con, self.presentada(), importe="100.000 €",
                                   con_quien="Telefónica")
        self.assertEqual((o["importe"], o["con_quien"]), (100000, "Telefónica"))
        self.assertEqual((o["resultado"], o["ganadores"]), (None, []))

    def test_sale_de_quien_gano_si_se_sabe_con_quien_ibas(self):
        ide = self.presentada(ganador="UTE TELEFÓNICA SOLUCIONES, S.A.U. - S2 GRUPO", importe=90000)
        self.assertIsNone(consultas.fijar_oferta(self.con, ide, importe=95000)["resultado"],
                          "sin decir con quién fuiste no se puede saber")
        o = consultas.fijar_oferta(self.con, ide, con_quien="Telefónica Soluciones")
        self.assertEqual((o["resultado"], o["decidido"]), ("ganada", False))
        o = consultas.fijar_oferta(self.con, ide, con_quien="Indra Sistemas, S.A.")
        self.assertEqual(o["resultado"], "perdida")
        self.assertEqual(o["importe"], 95000, "cada cambio toca solo lo suyo")

    def test_lo_que_marcas_manda_y_se_puede_quitar(self):
        ide = self.presentada(ganador="Indra Sistemas, S.A.", importe=90000)
        consultas.fijar_oferta(self.con, ide, con_quien="Telefónica")
        o = consultas.fijar_oferta(self.con, ide, resultado="ganada")
        self.assertEqual((o["resultado"], o["decidido"]), ("ganada", True))
        o = consultas.fijar_oferta(self.con, ide, resultado="")
        self.assertEqual((o["resultado"], o["decidido"]), ("perdida", False))
        with self.assertRaises(ValueError):
            consultas.fijar_oferta(self.con, ide, resultado="empatada")

    def test_la_desierta_o_anulada(self):
        for estado in ("resuelta", "anulada"):
            with self.subTest(estado=estado):
                ide = self.presentada(estado, estado=estado)
                clave = consultas.clave_de(self.con, ide)
                self.assertEqual(consultas.oferta_de(self.con, clave)["resultado"], "desierta")

    def test_el_mismo_ganador_en_dos_anuncios_es_uno(self):
        a = self.presentada("a", ganador="Indra Sistemas, S.A.", grupo="g")
        self.presentada("b", ganador="INDRA SISTEMAS SA", importe=90000, grupo="g", fuente="ted")
        o = consultas.oferta_de(self.con, consultas.clave_de(self.con, a))
        self.assertEqual(len(o["ganadores"]), 1)
        self.assertEqual(o["ganadores"][0]["importe"], 90000, "el que lo trae")

    def test_se_va_con_el_expediente_si_cambia_de_clave(self):
        ide = self.presentada(grupo="g-vieja")
        consultas.fijar_oferta(self.con, ide, importe=1000)
        antes = db._anuncios_de_lo_apuntado(self.con)
        self.con.execute("UPDATE licitaciones SET clave_grupo = 'g-nueva' WHERE id = ?", (ide,))
        db._mover_lo_apuntado(self.con, antes)
        self.assertEqual(consultas.oferta_de(self.con, "g-nueva")["importe"], 1000)

    def test_el_resumen_de_siguiendo(self):
        self.assertIsNone(consultas.siguiendo(self.con)["presentadas"], "sin presentar nada, no sale")
        ganada = self.presentada("ganada", ganador="Telefónica, S.A.", importe=90000)
        consultas.fijar_oferta(self.con, ganada, con_quien="Telefónica")
        for i in range(2):
            perdida = self.presentada(f"perdida-{i}", ganador="Indra Sistemas, S.A.")
            consultas.fijar_oferta(self.con, perdida, con_quien="Telefónica")
        self.presentada("esperando")
        self.alta("seguida", limite=5, revision="siguiendo")
        d = consultas.siguiendo(self.con)
        self.assertEqual({k: v for k, v in d["presentadas"].items() if k != "rivales"},
                         {"total": 4, "ganadas": 1, "perdidas": 2, "desiertas": 0,
                          "pendientes": 1, "ganado": 90000})
        self.assertEqual(d["presentadas"]["rivales"],
                         [{"empresa": "Indra Sistemas, S.A.", "veces": 2}])
        self.assertNotIn("oferta", d["en_plazo"][0], "lo que solo se sigue no tiene oferta")

    def test_ganar_con_ella_no_es_que_te_ganara(self):
        con_ella = self.presentada("con", ganador="Indra Sistemas, S.A.")
        consultas.fijar_oferta(self.con, con_ella, con_quien="Indra Sistemas")
        self.presentada("contra", ganador="Indra Sistemas, S.A.")
        t = consultas._donde_te_gano(self.con, consultas.normalizar_empresa("Indra Sistemas, S.A."), [])
        self.assertEqual((t["ganadas_por_ella"], t["presentadas_adjudicadas"]), (1, 2))
        self.assertEqual([x["id"] for x in t["juntos"]], [con_ella])


class TestServidor(Base):
    def setUp(self):
        super().setUp()
        srv = server.arrancar(0, self.bd)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.base = f"http://127.0.0.1:{srv.server_address[1]}"

    def _pedir(self, ruta, cuerpo=None):
        datos = json.dumps(cuerpo).encode() if cuerpo is not None else None
        pet = urllib.request.Request(self.base + ruta, data=datos,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(pet, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as exc:
            with exc:
                return exc.code, json.loads(exc.read())

    def test_se_guarda_y_sale_en_la_ficha(self):
        ide = self.alta("a", limite=5, revision="presentada")
        codigo, d = self._pedir("/api/oferta", {"licitacion_id": ide, "importe": "12.500 €"})
        self.assertEqual((codigo, d["oferta"]["importe"]), (200, 12500))
        self.assertEqual(self._pedir(f"/api/licitacion/{ide}")[1]["oferta"]["importe"], 12500)

    def test_solo_en_lo_presentado(self):
        ide = self.alta("a", limite=5, revision="siguiendo")
        self.assertNotIn("oferta", self._pedir(f"/api/licitacion/{ide}")[1])

    def test_lo_que_no_vale_se_dice(self):
        ide = self.alta("a", limite=5, revision="presentada")
        for cuerpo in ({}, {"licitacion_id": 999999, "importe": 1},
                       {"licitacion_id": ide, "importe": "mucho"},
                       {"licitacion_id": ide, "con_quien": ["a"]},
                       {"licitacion_id": ide, "resultado": "x"}):
            with self.subTest(cuerpo=cuerpo):
                self.assertEqual(self._pedir("/api/oferta", cuerpo)[0], 400)


if __name__ == "__main__":
    unittest.main()
