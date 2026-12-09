"""Pruebas de las mejoras: datos enriquecidos de PLACSP, NIF de adjudicatarios,
herencia de CCAA en TED, búsqueda FTS5 con operadores, alertas ampliadas,
exportación Excel en todas las vistas, desglose de lotes y selector de tema."""

from __future__ import annotations

import io
import json
import tempfile
import threading
import unittest
import urllib.request
import zipfile
from datetime import date
from pathlib import Path

from radar import avisos_cambios, consultas, db, server
from radar.model import Licitacion, parsear_prorroga
from radar.sources import placsp

FIXTURE_PLACSP = Path(__file__).resolve().parent / "fixtures" / "placsp_muestra.atom"


class TestPlacspEnriquecido(unittest.TestCase):
    def test_extrae_campos_enriquecidos_de_muestra_real(self):
        datos = FIXTURE_PLACSP.read_bytes()
        lics, _, _ = placsp.parsear_atom(datos, "licitaciones")
        self.assertTrue(lics)

        # Primera entrada: Ayuntamiento de Madrid (vehículo híbrido enchufable)
        primera = lics[0]
        self.assertEqual(primera.organo_telefono, "914800010")
        self.assertEqual(primera.organo_email, "agssyecontratacion@madrid.es")
        self.assertEqual(primera.organo_web, "http://www.madrid.es")
        self.assertIn("perfilContratante", primera.organo_perfil_url or "")
        self.assertEqual(primera.dir3, "L01280796")
        self.assertEqual(primera.nivel_admin, "Entidad Local")
        self.assertEqual(primera.organo_padre, "Ayuntamiento de Madrid")
        self.assertEqual(primera.peso_precio, 65.0)
        self.assertEqual(primera.peso_tecnico, 35.0)
        self.assertEqual(primera.peso_subjetivo, 0.0)
        self.assertEqual(len(primera.raw.get("criterios", [])), 4)
        self.assertIn("12 meses", primera.prorroga_texto or "")
        self.assertEqual(primera.prorroga_meses, 12.0)

        # Documentos nombrados y tipados sin romper `urls_pliegos` (list[str]).
        self.assertTrue(all(isinstance(u, str) for u in primera.urls_pliegos))
        tipos = {d["tipo"] for d in primera.documentos}
        self.assertIn("PCAP", tipos)
        self.assertIn("PPT", tipos)
        self.assertTrue(any("PCAP" in d["nombre"] for d in primera.documentos))

        # Entradas con adjudicación: NIF ganador, número de ofertas, rango y PYME.
        con_ofertas = [l for l in lics if l.num_ofertas is not None]
        self.assertTrue(con_ofertas, "debe extraer ReceivedTenderQuantity de la muestra")
        con_nif = [l for l in lics if l.nif_adjudicatario]
        self.assertTrue(con_nif, "debe extraer NIF del adjudicatario")
        con_rango = [l for l in lics if l.oferta_mas_baja is not None and l.oferta_mas_alta is not None]
        self.assertTrue(con_rango, "debe extraer LowerTenderAmount y HigherTenderAmount")
        con_age = [l for l in lics if l.nivel_admin == "Administración del Estado"]
        self.assertTrue(con_age, "debe clasificar Administración del Estado")

    def test_parsear_prorroga_descarta_negativos(self):
        self.assertEqual(parsear_prorroga("No procede"), (None, None))
        self.assertEqual(parsear_prorroga("No se prevén prórrogas"), (None, None))
        txt, meses = parsear_prorroga("Sí procede, por un máximo de 24 meses")
        self.assertIn("24 meses", txt)
        self.assertEqual(meses, 24.0)
        _, meses_a = parsear_prorroga("Prórroga de 1 año y 6 meses")
        self.assertEqual(meses_a, 18.0)

    def test_campos_enriquecidos_no_alteran_la_huella(self):
        base = Licitacion(fuente="placsp:licitaciones", id_externo="x1", objeto="Phishing",
                          organo="Ayto")
        enriquecida = Licitacion(
            fuente="placsp:licitaciones", id_externo="x1", objeto="Phishing", organo="Ayto",
            peso_precio=50.0, peso_tecnico=50.0, num_ofertas=4, nif_adjudicatario="B12345678",
            organo_telefono="910000000", organo_email="a@b.es", prorroga_texto="12 meses",
            nivel_admin="Entidad Local", organo_padre="Ayuntamiento", dir3="L01000001",
            documentos=[{"tipo": "PCAP", "nombre": "pcap.pdf", "url": "https://ej/pcap.pdf"}],
        )
        self.assertEqual(base.huella(), enriquecida.huella())


class TestNifCompetidoresYHerenciaTed(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.con = db.conectar(Path(self.dir.name) / "t.db")
        self.addCleanup(self.con.close)

    def _insertar(self, **kw):
        base = dict(fuente="placsp:licitaciones", id_externo="1", objeto="Phishing",
                    organo="Ayuntamiento de Ejemplo", estado="adjudicada",
                    fecha_publicacion="2026-03-01", importe_sin_iva=100_000,
                    importe_adjudicacion=90_000)
        base.update(kw)
        db.guardar(self.con, Licitacion(**base))
        lic_id = self.con.execute("SELECT id FROM licitaciones WHERE fuente = ? AND id_externo = ?",
                                  (base["fuente"], base["id_externo"])).fetchone()[0]
        self.con.execute(
            "INSERT OR IGNORE INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en)"
            " VALUES (?, 'Concienciación', 5.0, 'término fuerte: \"phishing\"', '2026-03-01')",
            (lic_id,),
        )
        self.con.commit()
        return lic_id

    def test_nif_fusiona_variantes_con_nombre_distinto(self):
        self._insertar(id_externo="1", expediente="E1", adjudicatario="ACME CYBER",
                       nif_adjudicatario="B87654321", clave_grupo="g1")
        self._insertar(id_externo="2", expediente="E2", adjudicatario="ACME CIBERSEGURIDAD ESPAÑA, S.L.",
                       nif_adjudicatario="B87654321", clave_grupo="g2")
        res = consultas.adjudicatarios(self.con)
        self.assertEqual(res["distintos"], 1)
        self.assertEqual(res["items"][0]["contratos"], 2)
        self.assertEqual(res["items"][0]["nifs"], ["B87654321"])

        ficha = consultas.ficha_competidor(self.con, "ACME CYBER")
        self.assertIsNotNone(ficha)
        self.assertEqual(ficha["cifras"]["ganados"], 2)
        self.assertEqual(ficha["nifs"], ["B87654321"])

    def test_heredar_ccaa_ted_por_grupo_y_por_organo(self):
        # 1) Mismo clave_grupo que PLACSP -> hereda Madrid
        self._insertar(fuente="placsp:licitaciones", id_externo="p1", clave_grupo="g-comun",
                       organo="Órgano Uno", ccaa="Madrid", nuts="ES300")
        t1 = self._insertar(fuente="ted", id_externo="t1", clave_grupo="g-comun",
                            organo="Organo Uno TED", ccaa=None)
        # 2) Sin grupo común, pero mismo órgano inequívoco -> hereda Cataluña
        self._insertar(fuente="placsp:agregadas", id_externo="p2", clave_grupo="g-cat",
                       organo="Generalitat de Catalunya", ccaa="Cataluña")
        t2 = self._insertar(fuente="ted", id_externo="t2", clave_grupo="g-ted-solo",
                            organo="Generalitat de Catalunya", ccaa=None)
        # 3) Órgano ambiguo en dos CCAA -> NO hereda nada
        self._insertar(fuente="placsp:licitaciones", id_externo="p3", clave_grupo="g-amb1",
                       organo="Entidad Multisede", ccaa="Madrid")
        self._insertar(fuente="placsp:licitaciones", id_externo="p4", clave_grupo="g-amb2",
                       organo="Entidad Multisede", ccaa="Galicia")
        t3 = self._insertar(fuente="ted", id_externo="t3", clave_grupo="g-ted-amb",
                            organo="Entidad Multisede", ccaa=None)

        actualizadas = db.heredar_ccaa_ted(self.con)
        self.assertEqual(actualizadas, 2)
        ccaa = lambda i: self.con.execute("SELECT ccaa FROM licitaciones WHERE id = ?", (i,)).fetchone()[0]
        self.assertEqual(ccaa(t1), "Madrid")
        self.assertEqual(ccaa(t2), "Cataluña")
        self.assertIsNone(ccaa(t3))


class TestConsultaFtsAmpliada(unittest.TestCase):
    def test_operadores_y_tolerancia(self):
        self.assertEqual(consultas.consulta_fts('"seguridad gestionada"'), '"seguridad gestionada"')
        self.assertEqual(consultas.consulta_fts("phishing OR smishing"), '"phishing"* OR "smishing"*')
        self.assertEqual(consultas.consulta_fts("ciberseguridad -limpieza"), '"ciberseguridad"* NOT "limpieza"*')
        self.assertEqual(consultas.consulta_fts("-limpieza"), '"limpieza"*')
        self.assertEqual(consultas.consulta_fts("OR phishing OR"), '"phishing"*')
        self.assertEqual(consultas.consulta_fts("300/2026/01033"), '"300 2026 01033"*')

    def test_consulta_real_en_sqlite_fts5(self):
        with tempfile.TemporaryDirectory() as d:
            con = db.conectar(Path(d) / "t.db")
            try:
                db.guardar(con, Licitacion(fuente="placsp:licitaciones", id_externo="1",
                                           objeto="Campaña phishing corporativo", expediente="EXP-2026/001"))
                db.guardar(con, Licitacion(fuente="placsp:licitaciones", id_externo="2",
                                           objeto="Campaña phishing y limpieza vial", expediente="EXP-2026/002"))
                db.guardar(con, Licitacion(fuente="placsp:licitaciones", id_externo="3",
                                           objeto="Protección smishing bancario", expediente="EXP-2026/003"))
                con.commit()
                buscar = lambda q: [r[0] for r in con.execute(
                    "SELECT rowid FROM licitaciones_fts WHERE licitaciones_fts MATCH ?",
                    (consultas.consulta_fts(q),))]
                self.assertEqual(len(buscar("phishing -limpieza")), 1)
                self.assertEqual(len(buscar("phishing OR smishing")), 3)
                self.assertEqual(len(buscar("EXP-2026/001")), 1)
            finally:
                con.close()


class TestAvisosCambiosAmpliados(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.con = db.conectar(Path(self.dir.name) / "t.db")
        self.addCleanup(self.con.close)

    def _ficha(self, **kw):
        base = dict(fuente="placsp:licitaciones", id_externo="1", objeto="Phishing",
                    organo="Ayto", estado="publicada", clave_grupo="g",
                    importe_sin_iva=100_000,
                    fecha_publicacion="2026-11-01",
                    fecha_actualizacion="2026-11-01T10:00:00+01:00",
                    fecha_limite_presentacion="2026-12-20T14:00:00+01:00")
        base.update(kw)
        db.guardar(self.con, Licitacion(**base))
        return self.con.execute("SELECT id FROM licitaciones WHERE id_externo = '1'").fetchone()[0]

    def test_desierta_evaluacion_importe_y_cierre_inminente(self):
        hoy_inicio = date(2026, 12, 1)
        lic_id = self._ficha()
        db.fijar_revision(self.con, lic_id, estado="siguiendo")
        avisos_cambios.reconocer(self.con, lic_id, hoy=hoy_inicio)
        self.assertEqual(avisos_cambios.pendientes(self.con, hoy=hoy_inicio), [])

        # Cierre inminente cuando faltan 2 días (18 dic para plazo 20 dic)
        hoy_cerca = date(2026, 12, 18)
        [c] = avisos_cambios.pendientes(self.con, hoy=hoy_cerca)
        self.assertEqual([h["tipo"] for h in c["cambios"]], ["cierre_inminente"])
        self.assertEqual(c["cambios"][0]["dias"], 2)
        avisos_cambios.marcar_vistos(self.con, [c["clave"]], hoy=hoy_cerca)
        self.assertEqual(avisos_cambios.pendientes(self.con, hoy=hoy_cerca), [])

        # Cambio de importe y paso a evaluación
        self._ficha(fecha_actualizacion="2026-12-19T10:00:00+01:00",
                    importe_sin_iva=140_000, estado="evaluacion")
        [c2] = avisos_cambios.pendientes(self.con, hoy=date(2026, 12, 19))
        tipos = [h["tipo"] for h in c2["cambios"]]
        self.assertIn("evaluacion", tipos)
        self.assertIn("importe_cambiado", tipos)
        avisos_cambios.marcar_vistos(self.con, [c2["clave"]], hoy=date(2026, 12, 19))

        # Declarada desierta / resuelta
        self._ficha(fecha_actualizacion="2026-12-22T10:00:00+01:00",
                    importe_sin_iva=140_000, estado="resuelta")
        [c3] = avisos_cambios.pendientes(self.con, hoy=date(2026, 12, 22))
        self.assertEqual([h["tipo"] for h in c3["cambios"]], ["resuelta"])


class TestServidorExcelLotesYAnalitica(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.ruta_bd = Path(self.dir.name) / "t.db"
        con = db.conectar(self.ruta_bd)
        try:
            lic = Licitacion(
                fuente="placsp:licitaciones", id_externo="1", expediente="EXP-1",
                objeto="Programa de phishing y concienciación", organo="Ayto Prueba",
                estado="adjudicada", ccaa="Madrid", nivel_admin="Entidad Local",
                organo_padre="Ayuntamiento de Prueba", dir3="L01000001",
                organo_telefono="910112233", organo_email="compras@prueba.es",
                importe_sin_iva=120_000, importe_adjudicacion=100_000,
                adjudicatario="SecCorp S.L.", nif_adjudicatario="B11111111",
                fecha_publicacion="2026-03-01", fecha_adjudicacion="2026-05-01",
                duracion_meses=12, prorroga_texto="Prórroga de 12 meses",
                peso_precio=40.0, peso_tecnico=60.0, peso_subjetivo=35.0,
                num_ofertas=3, oferta_mas_baja=95_000, oferta_mas_alta=115_000,
                ofertas_pyme=2, adjudicatario_pyme=True,
                documentos=[{"tipo": "PCAP", "nombre": "PCAP_prueba.pdf", "url": "https://ej/pcap.pdf"}],
                raw={
                    "lotes": [
                        {"lote": "1", "nombre": "Phishing simulado", "descripcion": "Campañas",
                         "cpv": ["72500000"], "importe": "80000"},
                        {"lote": "2", "nombre": "Soporte general", "descripcion": "Otros",
                         "cpv": ["72000000"], "importe": "40000"},
                    ],
                    "adjudicaciones": [
                        {"lote": "1", "adjudicatario": "SecCorp S.L.", "nif_adjudicatario": "B11111111",
                         "importe": "70000", "fecha": "2026-05-01", "num_ofertas": 3},
                    ],
                    "criterios": [
                        {"tipo": "OBJ", "es_precio": True, "peso": 40.0, "descripcion": "Precio"},
                        {"tipo": "SUBJ", "es_precio": False, "peso": 60.0, "descripcion": "Memoria técnica"},
                    ],
                },
            )
            db.guardar(con, lic)
            self.lic_id = con.execute("SELECT id FROM licitaciones").fetchone()[0]
            con.execute(
                "INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, lotes, importe_lotes, creado_en)"
                " VALUES (?, 'Concienciación', 5.0, 'término fuerte: \"phishing\"', ?, 80000, '2026-03-01')",
                (self.lic_id, json.dumps([{"lote": "1", "nombre": "Phishing simulado", "importe": 80000}])),
            )
            db.fijar_revision(con, self.lic_id, estado="siguiendo")
            con.commit()
        finally:
            con.close()

        self.srv = server.arrancar(puerto=0, ruta_bd=self.ruta_bd)
        self.puerto = self.srv.server_address[1]
        self.hilo = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.hilo.start()
        self.addCleanup(self._parar)

    def _parar(self):
        self.srv.shutdown()
        self.srv.server_close()

    def _get(self, ruta):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.puerto}{ruta}") as r:
            return r.status, r.headers.get("Content-Type", ""), r.read()

    def test_endpoints_excel_devuelven_xlsx_validos(self):
        for ruta, hoja_esperada in (
            ("/api/bandeja.xlsx?vivas=0", "Bandeja"),
            ("/api/siguiendo.xlsx", "En plazo"),
            ("/api/organismos.xlsx", "Organismos"),
            ("/api/adjudicatarios.xlsx", "Adjudicatarios"),
        ):
            with self.subTest(ruta=ruta):
                status, ctype, cuerpo = self._get(ruta)
                self.assertEqual(status, 200)
                self.assertIn("spreadsheetml", ctype)
                with zipfile.ZipFile(io.BytesIO(cuerpo)) as zf:
                    wb = zf.read("xl/workbook.xml").decode("utf-8")
                    self.assertIn(hoja_esperada, wb)

    def test_ficha_devuelve_lotes_criterios_documentos_y_filtro_nivel_admin(self):
        status, _, cuerpo = self._get(f"/api/licitacion/{self.lic_id}")
        self.assertEqual(status, 200)
        d = json.loads(cuerpo)
        self.assertEqual(len(d["lotes_detalle"]), 2)
        self.assertTrue(d["lotes_detalle"][0]["encaja"])
        self.assertEqual(d["lotes_detalle"][0]["adjudicatario"], "SecCorp S.L.")
        self.assertEqual(len(d["criterios"]), 2)
        self.assertEqual(d["documentos"][0]["tipo"], "PCAP")
        self.assertEqual(d["organo_telefono"], "910112233")

        # Filtro por nivel_admin
        _, _, b_ok = self._get("/api/bandeja?vivas=0&nivel_admin=Entidad%20Local")
        self.assertEqual(json.loads(b_ok)["total"], 1)
        _, _, b_no = self._get("/api/bandeja?vivas=0&nivel_admin=Universidad")
        self.assertEqual(json.loads(b_no)["total"], 0)

        # Ficha organismo trae contacto, criterios y competencia
        _, _, org_raw = self._get("/api/organismo?nombre=Ayto%20Prueba")
        org = json.loads(org_raw)
        self.assertEqual(org["contacto"]["telefono"], "910112233")
        self.assertEqual(org["contacto"]["nivel_admin"], "Entidad Local")
        self.assertEqual(org["criterios"]["sabidos"], 1)
        self.assertEqual(org["competencia"]["sabidos"], 1)
        self.assertEqual(org["competencia"]["gana_tecnica"], 1)


if __name__ == "__main__":
    unittest.main()
