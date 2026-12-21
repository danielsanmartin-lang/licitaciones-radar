"""Las fichas de organismo y de competidor, y el listado de organismos.

Lo que se protege: que cuenten como la Analítica —por expediente, con el ámbito de
perfiles o temática, sin lo descartado—, que un competidor junte sus razones sociales
como el ranking de Adjudicatarios, y que una ficha no se quede con datos viejos cuando la
base cambia.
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

ORGANO = "Ayuntamiento de Ávila"


def dia(desplazamiento: int) -> str:
    return (date.today() + timedelta(days=desplazamiento)).isoformat()


class Base(unittest.TestCase):
    def setUp(self):
        consultas._MEMO_FICHAS.clear()
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.bd = Path(self.dir.name) / "t.db"
        self.con = db.conectar(self.bd)
        self.addCleanup(self.con.close)

    def alta(self, ide, *, perfil="p", organo=ORGANO, grupo=None, publicada=-200,
             limite=None, estado="adjudicada", **extra) -> int:
        db.guardar(self.con, Licitacion(
            fuente="prueba", id_externo=ide, objeto=f"Objeto {ide}", organo=organo,
            fecha_publicacion=dia(publicada) + "T10:00:00", estado=estado,
            fecha_limite_presentacion=dia(limite) + "T14:00:00" if limite is not None else None,
            clave_grupo=grupo or f"g-{ide}", **extra,
        ))
        lic_id = self.con.execute(
            "SELECT id FROM licitaciones WHERE id_externo = ?", (ide,)).fetchone()[0]
        if perfil:
            self.con.execute(
                """INSERT INTO matches (licitacion_id, perfil, puntuacion, motivo, creado_en)
                   VALUES (?, ?, 3.0, 'prueba', ?)""", (lic_id, perfil, db.ahora()))
        self.con.commit()
        return lic_id


class TestTitulares(Base):
    """Las tres frases de arriba: solo lo que los datos sostienen."""

    def tipos(self, ficha):
        return [t["tipo"] for t in ficha["titulares"]]

    def test_con_dos_contratos_no_se_afirma_nada(self):
        for i in range(2):
            self.alta(f"x{i}", adjudicatario="Acme SL", importe_sin_iva=100.0,
                      importe_adjudicacion=60.0, num_ofertas=1)
        self.assertEqual(consultas.ficha_competidor(self.con, "Acme SL")["titulares"], [])
        self.assertEqual(consultas.ficha_organismo(self.con, ORGANO)["titulares"], [])

    def test_empresa_que_apenas_baja_y_depende_de_un_cliente(self):
        for i in range(40):
            self.alta(f"m{i}", organo=f"Órgano {i}", adjudicatario=f"Rival {i} SL",
                      importe_sin_iva=100_000.0, importe_adjudicacion=80_000.0 - i)
        for i in range(12):
            self.alta(f"s{i}", organo=ORGANO if i < 10 else f"Órgano {i}",
                      adjudicatario="Acme SL", importe_sin_iva=100_000.0,
                      importe_adjudicacion=98_000.0 - i)
        f = consultas.ficha_competidor(self.con, "Acme SL")
        self.assertEqual(self.tipos(f), ["baja_mercado", "cliente"])
        self.assertEqual(f["titulares"][1]["pct"], 83)
        self.assertLess(f["titulares"][0]["suya"], f["titulares"][0]["mercado"])

    def test_organismo_con_una_sola_oferta_y_un_proveedor_de_siempre(self):
        self.alta("abierto", estado="publicada", publicada=-5, limite=20)
        for i in range(12):
            self.alta(f"o{i}", adjudicatario="Acme SL" if i < 8 else f"Otra {i} SL",
                      num_ofertas=1 if i < 9 else 4)
        f = consultas.ficha_organismo(self.con, ORGANO)
        self.assertEqual(self.tipos(f), ["abiertos", "oferta_unica", "dominante"])
        self.assertEqual(f["titulares"][0]["cierra"][:10], dia(20))
        self.assertEqual((f["titulares"][1]["expedientes"], f["titulares"][1]["de"]), (9, 12))
        json.dumps(f)

    def test_las_muestras_del_mercado_no_viajan_en_la_respuesta(self):
        self.alta("a", adjudicatario="Acme SL", importe_adjudicacion=5.0)
        self.assertNotIn("muestras", json.dumps(consultas.ficha_competidor(self.con, "Acme SL")))


class TestOrganismo(Base):
    def setUp(self):
        super().setUp()
        # Un expediente con dos anuncios: el pliego y la adjudicación.
        self.alta("a-pliego", grupo="exp-a", publicada=-200, limite=-180, estado="publicada",
                  importe_sin_iva=100_000.0, nif_organo="P0501900E")
        self.alta("a-adj", grupo="exp-a", publicada=-150, importe_sin_iva=100_000.0,
                  importe_adjudicacion=80_000.0, adjudicatario="S2 GRUPO SOLUCIONES, S.L.U.",
                  fecha_adjudicacion=dia(-150), fecha_fin_prevista=dia(200))
        self.alta("b", publicada=-100, importe_sin_iva=30_000.0, importe_adjudicacion=27_000.0,
                  adjudicatario="Otra Empresa SA", fecha_adjudicacion=dia(-90))
        self.abierto = self.alta("c-abierto", publicada=-5, limite=20, estado="publicada",
                                 importe_sin_iva=50_000.0)
        self.alta("de-otro-perfil", perfil="q", publicada=-50)
        self.alta("de-otro-organo", organo="Diputación de Ávila")

    def test_cuenta_expedientes_con_las_reglas_de_la_analitica(self):
        f = consultas.ficha_organismo(self.con, ORGANO)
        c = f["cifras"]
        self.assertEqual((c["expedientes"], c["abiertos"], c["adjudicados"]), (4, 1, 2))
        # Baja del anuncio de adjudicación de cada expediente: 20 % y 10 %.
        self.assertEqual((c["baja_mediana"], c["baja_comparables"]), (15.0, 2))
        # Plazo del primer anuncio: 20 días en el pliego de exp-a, 25 en el abierto.
        self.assertEqual(c["plazo_expedientes"], 2)
        self.assertEqual(f["nifs"], ["P0501900E"])
        self.assertEqual(sum(m["expedientes"] for m in f["meses"]), 4)

    def test_varios_lotes_sin_el_importe_de_cada_uno_no_cuentan_en_la_baja(self):
        """La misma regla que la Analítica: el primer lote contra el total no es una baja."""
        self.alta("multilote", publicada=-80, importe_sin_iva=1_000_000.0,
                  importe_adjudicacion=700_000.0, adjudicatario="Lote Uno SL",
                  fecha_adjudicacion=dia(-70), raw={"lotes": [{"lote": "1"}, {"lote": "2"}]})
        consultas._MEMO_FICHAS.clear()
        c = consultas.ficha_organismo(self.con, ORGANO)["cifras"]
        self.assertEqual((c["baja_mediana"], c["baja_comparables"]), (15.0, 2))

    def test_lo_abierto_aparte_y_con_formato_de_tarjeta(self):
        f = consultas.ficha_organismo(self.con, ORGANO)
        self.assertEqual([it["id"] for it in f["abiertos"]], [self.abierto])
        tarjeta = f["abiertos"][0]
        self.assertEqual(tarjeta["dias_restantes"], 20)
        self.assertEqual(tarjeta["estado_revision"], "nuevo")
        self.assertEqual(f["anteriores_total"], 3)
        agrupado = next(it for it in f["anteriores"] if it["id_externo"] == "a-adj")
        self.assertEqual(agrupado["anuncios"], 2)

    def test_quien_gana_y_que_vence(self):
        f = consultas.ficha_organismo(self.con, ORGANO)
        self.assertEqual({e["empresa"] for e in f["adjudicatarios"]["empresas"]},
                         {"S2 GRUPO SOLUCIONES, S.L.U.", "Otra Empresa SA"})
        self.assertEqual([v["adjudicatario"] for v in f["vencen"]], ["S2 GRUPO SOLUCIONES, S.L.U."])
        self.assertEqual(f["vencen"][0]["dias_para_vencer"], 200)

    def test_el_ambito_manda(self):
        self.assertEqual(
            consultas.ficha_organismo(self.con, ORGANO, ambito=consultas.Ambito.de("q"))
            ["cifras"]["expedientes"], 1)
        self.assertIsNone(consultas.ficha_organismo(self.con, "Nadie"))

    def test_lo_descartado_no_cuenta_y_la_ficha_no_se_queda_vieja(self):
        self.assertEqual(consultas.ficha_organismo(self.con, ORGANO)["cifras"]["expedientes"], 4)
        db.fijar_revision(self.con, self.abierto, estado="descartado")
        self.con.commit()
        self.assertEqual(consultas.ficha_organismo(self.con, ORGANO)["cifras"]["expedientes"], 3)


class TestCompetidor(Base):
    def setUp(self):
        super().setUp()
        self.alta("s2-uno", organo="Ayuntamiento de Ávila", ccaa="Castilla y León",
                  adjudicatario="S2 GRUPO SOLUCIONES DE SEGURIDAD, S.L.U.",
                  importe_sin_iva=100_000.0, importe_adjudicacion=90_000.0,
                  fecha_adjudicacion="2025-03-01", fecha_fin_prevista=dia(100))
        self.alta("s2-dos", organo="Gobierno de Navarra", ccaa="Navarra",
                  adjudicatario="S2 Grupo Soluciones de Seguridad S.L.U.",
                  importe_sin_iva=50_000.0, importe_adjudicacion=40_000.0,
                  fecha_adjudicacion="2026-02-01")
        self.alta("s2-lote", organo="Gobierno de Navarra", ccaa="Navarra", grupo="g-s2-dos",
                  adjudicatario="S2 GRUPO SOLUCIONES DE SEGURIDAD, S.L.",
                  importe_adjudicacion=10_000.0, fecha_adjudicacion="2026-02-01")
        self.alta("otra", adjudicatario="Otra SA", importe_adjudicacion=5_000.0)

    def test_junta_las_razones_sociales_como_el_ranking(self):
        f = consultas.ficha_competidor(self.con, "S2 Grupo Soluciones de Seguridad, S.L.")
        self.assertEqual(len(f["variantes"]), 3)
        c = f["cifras"]
        # Dos expedientes: el lote va con el suyo y su importe es el mayor, no la suma.
        self.assertEqual((c["ganados"], c["importe"], c["organismos"]), (2, 130_000.0, 2))
        ranking = consultas.competencia(self.con, limite=5)
        s2 = next(e for e in ranking if e["empresa"].startswith("S2"))
        self.assertEqual(s2["organos"], c["organismos"])

    def test_dice_donde_gana_cuando_y_que_le_vence(self):
        f = consultas.ficha_competidor(self.con, "S2 GRUPO SOLUCIONES DE SEGURIDAD SLU")
        self.assertEqual([a["anio"] for a in f["por_anio"]], ["2025", "2026"])
        self.assertEqual({x["ccaa"] for x in f["comunidades"]}, {"Castilla y León", "Navarra"})
        self.assertEqual(f["organismos"][0]["organo"], "Ayuntamiento de Ávila")
        self.assertEqual(len(f["vencen"]), 1)
        self.assertTrue(f["contratos"][0]["fecha_adjudicacion"].startswith("2026-02-01"))
        self.assertEqual(f["cifras"]["baja_mediana"], 15.0)

    def test_el_titulo_es_la_empresa_y_no_la_lista_de_ganadoras(self):
        # Un expediente por lotes trae a todas las ganadoras en el mismo campo; la ficha
        # se titulaba con la variante más larga, que era esa lista entera.
        self.alta("lotes", adjudicatario="Una Muy Larga Consultora Tecnológica SL"
                  " || S2 GRUPO SOLUCIONES DE SEGURIDAD SLU · Otra SA",
                  importe_adjudicacion=9_000.0, fecha_adjudicacion="2026-03-01")
        consultas._MEMO_FICHAS.clear()
        f = consultas.ficha_competidor(self.con, "S2 Grupo Soluciones de Seguridad, S.L.")
        self.assertTrue(f["empresa"].upper().startswith("S2 GRUPO"), f["empresa"])
        self.assertFalse(any("·" in v or "||" in v for v in f["variantes"]))
        self.assertEqual(f["cifras"]["ganados"], 3)

    def test_una_empresa_que_no_esta_no_tiene_ficha(self):
        self.assertIsNone(consultas.ficha_competidor(self.con, "Inexistente SL"))
        self.assertIsNone(consultas.ficha_competidor(self.con, "S.L."))


class TestOrganismos(Base):
    def test_ordena_por_expedientes_y_busca_sin_acentos(self):
        self.alta("a1")
        self.alta("a2", estado="publicada", limite=10)
        self.alta("d1", organo="Diputación de Ávila")
        o = consultas.organismos(self.con)
        self.assertEqual([x["organo"] for x in o["items"]],
                         [ORGANO, "Diputación de Ávila"])
        self.assertEqual((o["items"][0]["expedientes"], o["items"][0]["abiertos"]), (2, 1))
        self.assertEqual([x["organo"] for x in consultas.organismos(self.con, q="DIPUTACION")
                          ["items"]], ["Diputación de Ávila"])


class TestAdjudicatarios(Base):
    """La pestaña tenía el ranking de las 30 primeras y ningún buscador: una empresa con
    dos contratos no había forma de encontrarla. Organismos sí lo tenía."""

    def setUp(self):
        super().setUp()
        self.alta("s2", adjudicatario="S2 GRUPO SOLUCIONES DE SEGURIDAD, S.L.U.",
                  importe_adjudicacion=100_000.0)
        self.alta("s2-bis", adjudicatario="S2 Grupo Soluciones de Seguridad S.L.",
                  importe_adjudicacion=50_000.0)
        self.alta("otra", adjudicatario="Telefónica Soluciones SA",
                  importe_adjudicacion=5_000.0)

    def test_busca_sin_acentos_ni_razon_social(self):
        d = consultas.adjudicatarios(self.con, q="telefonica")
        self.assertEqual([e["empresa"] for e in d["items"]], ["Telefónica Soluciones SA"])
        self.assertEqual((d["total"], d["distintos"]), (1, 2))
        d = consultas.adjudicatarios(self.con, q="s2 grupo slu")
        self.assertEqual(len(d["items"]), 1)
        self.assertEqual(d["items"][0]["contratos"], 2, "las dos razones sociales juntas")

    def test_buscar_no_cambia_las_cifras_del_ranking(self):
        sin = {e["empresa"]: e for e in consultas.adjudicatarios(self.con)["items"]}
        con = consultas.adjudicatarios(self.con, q="soluciones")["items"]
        self.assertEqual(len(con), 2)
        for e in con:
            self.assertEqual(e, sin[e["empresa"]])
        self.assertEqual(consultas.adjudicatarios(self.con, q="nadie")["items"], [])

    def test_si_no_sale_en_tus_perfiles_busca_en_toda_la_it(self):
        """TRC, partner, no tiene ni una adjudicación en los perfiles y 111 en IT: buscarla
        daba una lista vacía, como si no existiera."""
        lic = self.alta("trc", perfil=None, adjudicatario="TRC INFORMATICA, S.L.",
                        importe_adjudicacion=1_000.0)
        self.con.execute("INSERT INTO categorias (licitacion_id, categoria) VALUES (?, ?)",
                         (lic, "software"))
        self.con.commit()
        d = consultas.adjudicatarios(self.con, q="trc informatica")
        self.assertEqual(d["items"], [])
        fuera = d["otro_ambito"]
        self.assertEqual((fuera["categoria"], fuera["nombre"], fuera["total"]),
                         ("it", "Toda la IT", 1))
        self.assertEqual([e["empresa"] for e in fuera["items"]], ["TRC INFORMATICA, S.L."])
        # Con algo en tus perfiles, debajo van las que solo están en Toda la IT, sin repetir
        # las de aquí aunque también estén allí.
        bat = self.alta("bat", adjudicatario="TRC BAT, S.L.", importe_adjudicacion=500.0)
        self.con.execute("INSERT INTO categorias (licitacion_id, categoria) VALUES (?, ?)",
                         (bat, "software"))
        self.con.commit()
        d = consultas.adjudicatarios(self.con, q="trc")
        self.assertEqual([e["empresa"] for e in d["items"]], ["TRC BAT, S.L."])
        self.assertEqual([e["empresa"] for e in d["otro_ambito"]["items"]],
                         ["TRC INFORMATICA, S.L."])
        # Si en Toda la IT no hay nada más, no hay nada que decir; mirándola ya, tampoco.
        self.assertNotIn("otro_ambito", consultas.adjudicatarios(self.con, q="s2 grupo"))
        it = consultas.Ambito.de(categoria="it")
        self.assertNotIn("otro_ambito", consultas.adjudicatarios(self.con, ambito=it, q="nadie"))
        # Si tampoco está en Toda la IT se dice igual, con total 0.
        fuera = consultas.adjudicatarios(self.con, q="nadie")["otro_ambito"]
        self.assertEqual((fuera["total"], fuera["items"]), (0, []))

    def test_competencia_sigue_devolviendo_la_lista(self):
        self.assertEqual(consultas.competencia(self.con, limite=1),
                         consultas.adjudicatarios(self.con, limite=1)["items"])


class TestListaYFichaCuadran(Base):
    """La lista de Adjudicatarios y la ficha de la empresa daban cifras distintas: la lista
    contaba anuncios (cada lote, una vez) y no quitaba lo descartado; la ficha repartía el
    importe de lo ganado con otras de forma distinta y juntaba menos razones sociales."""

    def cifras(self, nombre):
        lista = next(e for e in consultas.adjudicatarios(self.con, limite=50)["items"]
                     if e["empresa"].upper().startswith(nombre.upper()))
        ficha = consultas.ficha_competidor(self.con, lista["empresa"])["cifras"]
        return ((lista["contratos"], round(lista["importe"]), lista["organos"]),
                (ficha["ganados"], round(ficha["importe"]), ficha["organismos"]))

    def test_cuenta_expedientes_y_no_anuncios(self):
        self.alta("lote-1", grupo="exp", adjudicatario="Acme SL", importe_adjudicacion=60_000.0)
        self.alta("lote-2", grupo="exp", adjudicatario="Acme SL", importe_adjudicacion=40_000.0)
        self.alta("otro", adjudicatario="Acme SL", importe_adjudicacion=10_000.0)
        lista, ficha = self.cifras("Acme")
        self.assertEqual(lista, (2, 70_000, 1))
        self.assertEqual(lista, ficha)

    def test_lo_descartado_no_cuenta_en_la_lista(self):
        self.alta("uno", adjudicatario="Acme SL", importe_adjudicacion=1_000.0)
        fuera = self.alta("dos", adjudicatario="Acme SL", importe_adjudicacion=1_000.0)
        db.fijar_revision(self.con, fuera, estado="descartado")
        self.con.commit()
        lista, ficha = self.cifras("Acme")
        self.assertEqual(lista[0], 1)
        self.assertEqual(lista, ficha)

    def test_lo_ganado_con_otras_se_reparte_igual_en_las_dos(self):
        self.alta("compartido", adjudicatario="Acme SL · Beta SA || Gamma SL",
                  importe_adjudicacion=90_000.0)
        lista, ficha = self.cifras("Acme")
        self.assertEqual(lista, (1, 30_000, 1))
        self.assertEqual(lista, ficha)
        c = consultas.ficha_competidor(self.con, "Acme SL")["contratos"][0]
        self.assertEqual((c["importe"], c["importe_expediente"], c["con_otras"]),
                         (30_000.0, 90_000.0, 2))

    def test_junta_por_nif_aunque_casi_ningun_anuncio_lo_traiga(self):
        # Como TAISA: un anuncio con NIF une las dos formas del nombre, y los demás de
        # cada una no lo traen. La ficha solo sumaba los que llevaban el NIF.
        self.alta("con-nif-1", adjudicatario="Técnicos Asociados SAU (TAISA)",
                  nif_adjudicatario="A79054748", importe_adjudicacion=1_000.0)
        self.alta("con-nif-2", adjudicatario="Técnicos Asociados, SAU",
                  nif_adjudicatario="A79054748", importe_adjudicacion=1_000.0)
        for i in range(3):
            self.alta(f"sin-nif-{i}", adjudicatario="TÉCNICOS ASOCIADOS, S.A.U.",
                      organo=f"Órgano {i}", importe_adjudicacion=1_000.0)
        lista, ficha = self.cifras("Técnicos Asociados SAU (TAISA)")
        self.assertEqual(lista[0], 5)
        self.assertEqual(lista, ficha)
        f = consultas.ficha_competidor(self.con, "Técnicos Asociados, SAU")
        self.assertEqual(f["cifras"]["ganados"], 5)
        self.assertEqual(f["empresa"], "Técnicos Asociados SAU (TAISA)")

    def test_no_es_rival_de_si_misma(self):
        self.alta("a", adjudicatario="Técnicos Asociados SAU (TAISA)",
                  nif_adjudicatario="A79054748", importe_adjudicacion=1_000.0)
        self.alta("b", adjudicatario="Técnicos Asociados, SAU",
                  nif_adjudicatario="A79054748", importe_adjudicacion=1_000.0)
        self.alta("c", adjudicatario="Rival SL", importe_adjudicacion=1_000.0)
        f = consultas.ficha_competidor(self.con, "Técnicos Asociados SAU (TAISA)")
        self.assertEqual([r["empresa"] for r in f["rivales"]["rivales"]], ["Rival SL"])


class TestRutas(Base):
    def setUp(self):
        super().setUp()
        self.alta("a1", adjudicatario="Ganadora SL", importe_adjudicacion=1000.0)
        self.srv = server.arrancar(0, self.bd)
        hilo = threading.Thread(target=self.srv.serve_forever, daemon=True)
        hilo.start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"

    def pedir(self, ruta):
        try:
            with urllib.request.urlopen(self.base + ruta, timeout=5) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_las_tres_rutas(self):
        nombre = urllib.parse.quote(ORGANO)
        self.assertEqual(self.pedir("/api/organismos")[1]["items"][0]["organo"], ORGANO)
        codigo, d = self.pedir(f"/api/organismo?nombre={nombre}")
        self.assertEqual((codigo, d["cifras"]["expedientes"]), (200, 1))
        codigo, d = self.pedir("/api/competidor?empresa=Ganadora%20S.L.")
        self.assertEqual((codigo, d["cifras"]["ganados"]), (200, 1))

    def test_adjudicatarios_con_buscador(self):
        codigo, d = self.pedir("/api/adjudicatarios?q=ganadora")
        self.assertEqual((codigo, [e["empresa"] for e in d["items"]], d["distintos"]),
                         (200, ["Ganadora SL"], 1))
        self.assertEqual(self.pedir("/api/adjudicatarios?q=nadie")[1]["items"], [])

    def test_sin_nombre_400_y_sin_datos_404(self):
        self.assertEqual(self.pedir("/api/organismo")[0], 400)
        self.assertEqual(self.pedir("/api/competidor")[0], 400)
        codigo, d = self.pedir("/api/organismo?nombre=Nadie")
        self.assertEqual(codigo, 404)
        self.assertIn("Todos los perfiles", d["error"])
        self.assertEqual(self.pedir(f"/api/organismo?nombre=x&categoria=resto")[0], 400)


if __name__ == "__main__":
    unittest.main()
