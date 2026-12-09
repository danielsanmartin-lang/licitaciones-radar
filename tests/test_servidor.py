"""Guardas del servidor local y respuestas que la pantalla necesita para no mentir.

- Cualquier web abierta en el navegador podía mandar un POST al puerto local (reescribir
  los términos, lanzar la actualización): ahora se exige nuestro `Host` y, si viene,
  nuestro `Origin`.
- `/../web.anterior/app.js` se servía: el filtro de estáticos comparaba texto.
- Con la base ocupada por una búsqueda, el hilo moría sin responder y la pantalla daba el
  cambio por guardado.
- Guardar términos durante una búsqueda acababa deshecho por la propia búsqueda.
"""

import http.client
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from radar import busqueda, consultas, db, matching, server
from radar.model import Licitacion


class TestServidor(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        ruta = Path(self.dir.name) / "t.db"
        con = db.conectar(ruta)
        for i in (1, 2):
            db.guardar(con, Licitacion(
                fuente="prueba", id_externo=str(i), objeto=f"Concienciación ACME S.L. {i}",
                organo="Ayuntamiento X", estado="publicada", expediente="EXP-2024/001",
                fecha_publicacion="2026-12-01"))
        con.commit()
        con.close()
        self.servidor = server.arrancar(0, ruta)
        self.puerto = self.servidor.server_address[1]
        threading.Thread(target=self.servidor.serve_forever, daemon=True).start()
        self.addCleanup(self.servidor.server_close)
        self.addCleanup(self.servidor.shutdown)

    def pedir(self, metodo, ruta, cuerpo=None, cabeceras=None):
        c = http.client.HTTPConnection("127.0.0.1", self.puerto, timeout=10)
        self.addCleanup(c.close)
        datos = None if cuerpo is None else json.dumps(cuerpo).encode()
        # `skip_host` para poder mandar un Host ajeno; si no se da, el nuestro.
        c.putrequest(metodo, ruta, skip_host=True, skip_accept_encoding=True)
        todas = {"Host": f"127.0.0.1:{self.puerto}", **(cabeceras or {})}
        if datos is not None:
            todas["Content-Length"] = str(len(datos))
        for k, v in todas.items():
            c.putheader(k, v)
        c.endheaders(datos)
        r = c.getresponse()
        cuerpo = r.read()
        try:
            return r.status, json.loads(cuerpo)
        except ValueError:
            return r.status, None

    def test_un_host_ajeno_no_entra(self):
        """DNS rebinding: el dominio ajeno llega con su nombre en `Host`."""
        codigo, _ = self.pedir("GET", "/api/resumen", cabeceras={"Host": "malo.example:80"})
        self.assertEqual(codigo, 403)

    def test_un_post_desde_otra_web_no_entra(self):
        codigo, _ = self.pedir("POST", "/api/revision", {"licitacion_id": 1, "estado": "siguiendo"},
                               {"Origin": "https://malo.example", "Content-Type": "text/plain"})
        self.assertEqual(codigo, 403)

    def test_desde_la_propia_pagina_si(self):
        codigo, d = self.pedir("POST", "/api/revision", {"licitacion_id": 1, "estado": "siguiendo"},
                               {"Origin": f"http://localhost:{self.puerto}",
                                "Content-Type": "application/json"})
        self.assertEqual(codigo, 200)

    def test_el_lanzador_de_macos_sin_cabeceras_si(self):
        """El lanzador ya instalado manda su POST sin `Origin` ni `Content-Type`."""
        codigo, _ = self.pedir("POST", "/api/revision", {"licitacion_id": 1, "notas": "x"})
        self.assertEqual(codigo, 200)

    def test_no_sirve_carpetas_hermanas_de_web(self):
        codigo, _ = self.pedir("GET", "/../web.anterior/app.js")
        self.assertEqual(codigo, 404)

    def test_la_revision_devuelve_los_anuncios_tocados(self):
        """Los dos anuncios son del mismo expediente: la bandeja actualiza los dos."""
        codigo, d = self.pedir("POST", "/api/revision", {"licitacion_id": 1, "estado": "descartado",
                                                         "motivo_descarte": "otro"})
        self.assertEqual(codigo, 200)
        self.assertEqual(sorted(d["ids"]), [1, 2])

    def test_base_ocupada_responde_503(self):
        with mock.patch.object(db, "fijar_revision",
                               side_effect=sqlite3.OperationalError("database is locked")):
            codigo, d = self.pedir("POST", "/api/revision",
                                   {"licitacion_id": 1, "estado": "siguiendo"})
        self.assertEqual(codigo, 503)
        self.assertIn("ocupada", d["error"])

    def test_busqueda_con_puntos_y_guiones(self):
        for q in ("S.L.", "EXP-2024/001", "ciber-seguridad", "Ayto.%20de%20X"):
            with self.subTest(q=q):
                codigo, d = self.pedir("GET", f"/api/bandeja?q={q}&estado=")
                self.assertEqual(codigo, 200, d)

    def test_terminos_durante_una_busqueda_se_aplican_al_terminar(self):
        perfiles = [{"nombre": "P", "terminos_fuertes": ["phishing"]}]
        with mock.patch.object(busqueda, "en_marcha", return_value={"pid": 1}), \
                mock.patch.object(matching, "validar_perfiles", return_value=[]), \
                mock.patch.object(matching, "guardar_perfiles") as guardar, \
                mock.patch.object(matching, "reevaluar") as reevaluar:
            codigo, d = self.pedir("POST", "/api/perfiles", {"perfiles": perfiles})
        self.assertEqual(codigo, 200)
        self.assertTrue(d["pendiente"])
        guardar.assert_called_once()
        reevaluar.assert_not_called()


class TestConsultaFts(unittest.TestCase):
    def test_lo_que_fallaba(self):
        casos = {
            "S.L.": '"S L"*',
            "EXP-2024/001": '"EXP 2024 001"*',
            "ciber-seguridad": '"ciber seguridad"*',
            "Ayto. de Madrid": '"Ayto"* "de"* "Madrid"*',
            '"abc': '"abc"*',
            ":::": None,
            "": None,
        }
        for texto, esperado in casos.items():
            with self.subTest(texto=texto):
                self.assertEqual(consultas.consulta_fts(texto), esperado)


if __name__ == "__main__":
    unittest.main()
