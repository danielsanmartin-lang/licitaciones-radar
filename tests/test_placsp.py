"""Parser de los ficheros ATOM/CODICE de PLACSP.

Los fixtures son descargas reales de la sindicación, no XML inventado: los códigos
CODICE y los caminos de los elementos se han comprobado contra las listas oficiales
publicadas por la propia plataforma.
"""

import os
import tempfile
import time
import unittest
import zipfile
from datetime import date
from pathlib import Path
from unittest import mock

from radar import net
from radar.model import ESTADO_ADJUDICADA, ESTADO_PREVIO
from radar.sources import placsp
from radar.sources.placsp import (
    PROCEDIMIENTOS, TIPOS_CONTRATO, FuentePLACSP, parsear_atom,
)

FIXTURES = Path(__file__).parent / "fixtures"


def atom_vacio(pagina: int, updated: str) -> bytes:
    """Un feed sin entradas pero con `rel=next`: basta para contar páginas."""
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<feed xmlns="http://www.w3.org/2005/Atom">'
        f"<updated>{updated}</updated>"
        f'<link rel="next" href="https://ejemplo/pagina{pagina + 1}.atom"/>'
        "</feed>"
    ).encode()


class TestLicitaciones(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        datos = (FIXTURES / "placsp_muestra.atom").read_bytes()
        cls.lics, cls.siguiente, cls.updated = parsear_atom(datos, "licitaciones")

    def test_parsea_todas_las_entradas(self):
        self.assertEqual(len(self.lics), 21)

    def test_encadena_la_pagina_siguiente(self):
        """Sin `rel=next` no hay ingesta incremental posible."""
        self.assertIsNotNone(self.siguiente)
        self.assertIn("licitacionesPerfilesContratanteCompleto3_", self.siguiente)
        self.assertTrue(self.siguiente.endswith(".atom"))

    def test_updated_del_feed_no_es_el_de_una_entrada(self):
        self.assertIsNotNone(self.updated)
        self.assertTrue(self.updated.startswith("2026-"))

    def test_campos_esenciales_en_todas(self):
        """Si falta cualquiera de estos, la licitación no es utilizable comercialmente."""
        for campo in ("expediente", "organo", "objeto", "url_detalle",
                      "fecha_limite_presentacion", "importe_referencia"):
            with self.subTest(campo=campo):
                faltan = [l for l in self.lics if not getattr(l, campo)]
                self.assertEqual(faltan, [], f"{len(faltan)} sin {campo}")

    def test_codigos_traducidos_no_quedan_en_bruto(self):
        for l in self.lics:
            with self.subTest(exp=l.expediente):
                self.assertIn(l.procedimiento, PROCEDIMIENTOS.values())
                self.assertIn(l.tipo_contrato, TIPOS_CONTRATO.values())

    def test_procedimiento_9_es_abierto_simplificado(self):
        """El 9 es el más frecuente y se confunde con el 10."""
        self.assertEqual(PROCEDIMIENTOS["9"], "Abierto simplificado")
        self.assertEqual(PROCEDIMIENTOS["10"], "Asociación para la innovación")

    def test_procedimiento_14_es_el_simplificado_abreviado(self):
        """Lo estrenó PLACSP en noviembre de 2026 (lista 2.13) y salía «14» en la tarjeta."""
        self.assertEqual(PROCEDIMIENTOS["14"], "Abierto simplificado abreviado")

    def test_adjudicaciones_traen_adjudicatario_e_importe(self):
        adjudicadas = [l for l in self.lics if l.estado == ESTADO_ADJUDICADA]
        self.assertTrue(adjudicadas)
        for l in adjudicadas:
            with self.subTest(exp=l.expediente):
                self.assertTrue(l.adjudicatario)
                self.assertTrue(l.importe_adjudicacion)
                self.assertTrue(l.fecha_adjudicacion)

    def test_ccaa_se_deduce_del_nuts(self):
        con_ccaa = [l for l in self.lics if l.ccaa]
        self.assertEqual(len(con_ccaa), len(self.lics))

    def test_solo_recoge_pliegos_no_las_actas_de_la_mesa(self):
        """Un expediente trae hasta 20 documentos: actas, anexos, composición de la
        mesa... Solo se guardan los pliegos (Legal/Technical/Additional), que van
        por el servlet de descarga; los demás cuelgan de GeneralDocument y usan
        rutas `docAccCmpnt`."""
        for l in self.lics:
            for url in l.urls_pliegos:
                with self.subTest(exp=l.expediente, url=url[:60]):
                    self.assertNotIn("docAccCmpnt", url)

    def test_las_urls_conservan_su_codificacion_tal_y_como_vienen(self):
        """PLACSP publica las URLs ya percent-encoded y hay que dejarlas quietas.

        El `idEvl` del deeplink y el `cifrado` del servlet de documentos son base64, así
        que llevan `%2F`, `%2B` y `%3D%3D`. Volver a codificarlos —un `encodeURI` de más
        en la interfaz, que es lo que pasaba— convierte `%3D` en `%253D`: el portal deja
        de resolver el deeplink y suelta al usuario en la portada, y el pliego no se
        descarga. Aquí se protege el lado de Python; el pintado no tiene runner de JS.
        """
        detalles = [l.url_detalle for l in self.lics if "idEvl=" in (l.url_detalle or "")]
        self.assertTrue(detalles, "el fixture trae deeplinks con idEvl")
        for url in detalles:
            with self.subTest(url=url[-40:]):
                self.assertNotIn("%25", url, "doble codificación")
                self.assertIn("&idEvl=", url, "el & llega desescapado, no como &amp;")
        pliegos = [u for l in self.lics for u in l.urls_pliegos if "cifrado=" in u]
        self.assertTrue(pliegos, "el fixture trae enlaces del servlet de documentos")
        for url in pliegos:
            with self.subTest(url=url[:60]):
                self.assertNotIn("%25", url)
                self.assertIn("%3D", url, "el padding del base64 sigue codificado una vez")

    def test_el_texto_de_busqueda_incluye_los_lotes(self):
        con_lotes = [l for l in self.lics if l.lote_desc]
        self.assertTrue(con_lotes, "el fixture debe tener alguna con lotes")
        for l in con_lotes:
            self.assertIn(l.lote_desc.split("\n")[0][:20], l.texto_busqueda)

    def test_idempotencia_del_parseo(self):
        datos = (FIXTURES / "placsp_muestra.atom").read_bytes()
        otra_vez, _, _ = parsear_atom(datos, "licitaciones")
        self.assertEqual(
            [l.huella() for l in self.lics], [l.huella() for l in otra_vez],
            "el mismo fichero debe producir exactamente las mismas huellas",
        )


class TestConsultasPreliminares(unittest.TestCase):
    """Formato distinto: PreliminaryMarketConsultationStatus, no ContractFolderStatus."""

    @classmethod
    def setUpClass(cls):
        datos = (FIXTURES / "placsp_cpm_muestra.atom").read_bytes()
        cls.lics, _, _ = parsear_atom(datos, "consultas_previas")

    def test_parsea_las_consultas(self):
        self.assertGreater(len(self.lics), 300)

    def test_todas_en_estado_previo(self):
        for l in self.lics:
            self.assertEqual(l.estado, ESTADO_PREVIO)

    def test_trae_expediente_organo_y_plazo(self):
        for campo in ("expediente", "organo", "objeto", "fecha_limite_presentacion"):
            with self.subTest(campo=campo):
                faltan = [l for l in self.lics if not getattr(l, campo)]
                self.assertLessEqual(
                    len(faltan), len(self.lics) * 0.05, f"demasiadas sin {campo}"
                )

    def test_sin_importe_no_se_inventa_uno(self):
        """Las consultas previas no publican presupuesto; el filtro por importe
        debe ignorar los desconocidos, no descartarlos."""
        self.assertTrue(any(l.importe_referencia is None for l in self.lics))

    def test_la_fuente_las_identifica_como_consulta_previa(self):
        for l in self.lics:
            self.assertEqual(l.fuente, "placsp:consultas_previas")


class TestPrimeraPasada(unittest.TestCase):
    """Cuántas páginas del feed diario se traen cuando todavía no hay cursor.

    Este es el número que dejaba una instalación nueva con 51 coincidencias: una sola
    página del feed y, acto seguido, el cursor escrito en la posición de hoy. A partir
    de ahí la ingesta incremental —con razón— solo mira hacia delante, así que ese
    hueco no lo rellena nadie. La carga inicial sube el tope para cerrarlo.
    """

    def setUp(self):
        self.paginas = 0

    def _descargar_falso(self, url, **kw):
        # La cadena real va hacia atrás en el tiempo: la primera página es el snapshot
        # de hoy y cada `rel=next` es más antiguo.
        self.paginas += 1
        updated = f"2026-08-{11 - self.paginas:02d}T03:00:00+02:00"
        return atom_vacio(self.paginas, updated), {}, 200

    def _consumir(self, fuente, cursor=None):
        with mock.patch("radar.sources.placsp.net.descargar", self._descargar_falso):
            list(fuente.incremental(cursor))

    def test_por_defecto_una_sola_pagina(self):
        """Es lo que necesita la ingesta de cada mañana; cambiarlo la haría lenta."""
        self._consumir(FuentePLACSP("licitaciones"))
        self.assertEqual(self.paginas, 1)

    def test_la_carga_inicial_pide_varias(self):
        self._consumir(FuentePLACSP("licitaciones", paginas_primera_vez=5))
        self.assertEqual(self.paginas, 5)

    def test_nunca_menos_de_una(self):
        self._consumir(FuentePLACSP("licitaciones", paginas_primera_vez=0))
        self.assertEqual(self.paginas, 1)

    def test_no_pasa_del_tope_general(self):
        self._consumir(FuentePLACSP("licitaciones", paginas_primera_vez=99,
                                    max_paginas=4))
        self.assertEqual(self.paginas, 4)

    def test_con_cursor_manda_el_cursor_y_no_el_tope(self):
        """Con cursor la condición de parada es haber alcanzado el snapshot que ya
        teníamos; el tope de la primera vez no debe entrar en juego."""
        self._consumir(FuentePLACSP("licitaciones", paginas_primera_vez=1),
                       cursor="2026-08-08T03:00:00+02:00")
        self.assertEqual(self.paginas, 3)


class TestSinCambios(unittest.TestCase):
    """Si el feed es el mismo de la última vez, no se vuelve a bajar."""

    CURSOR = "2026-12-24T02:10:18+01:00"

    def _traer(self, etag, cursor, respuesta):
        fuente = FuentePLACSP("consultas_previas")
        fuente.usar_etag(etag)
        with mock.patch("radar.sources.placsp.net.descargar",
                        side_effect=respuesta) as bajar:
            fichas = list(fuente.incremental(cursor))
        return fuente, fichas, bajar

    def test_un_304_no_trae_nada_y_la_fuente_sigue_al_dia(self):
        fuente, fichas, bajar = self._traer('"a-1"', self.CURSOR, [(b"", {}, 304)])
        self.assertEqual(bajar.call_args.kwargs["etag"], '"a-1"')
        self.assertEqual(fichas, [])
        # Sin cursor nuevo no se toca el guardado, y con la frescura de entonces
        # `consultas.salud` sigue sabiendo desde cuándo no publica.
        self.assertIsNone(fuente.cursor_nuevo())
        self.assertEqual(fuente.frescura(), self.CURSOR)

    def test_solo_se_pregunta_por_la_primera_pagina(self):
        paginas = [(atom_vacio(i, f"2026-12-{28 - i}T00:00:00+01:00"), {"Etag": f'"{i}-1"'}, 200)
                   for i in range(1, 5)]
        fuente, _, bajar = self._traer('"a-1"', self.CURSOR, paginas)
        self.assertEqual([c.kwargs["etag"] for c in bajar.call_args_list],
                         ['"a-1"', None, None, None])
        self.assertEqual(fuente.etag_nuevo(), '"1-1"', "el de la primera, que es la de hoy")

    def test_sin_cursor_se_baja_siempre(self):
        """Sin cursor no se ha traído nada: un 304 dejaría la base vacía."""
        _, _, bajar = self._traer(
            '"a-1"', None, [(atom_vacio(1, "2026-12-27T00:00:00+01:00"), {}, 200)])
        self.assertIsNone(bajar.call_args.kwargs["etag"])


class TestHistoricoZip(unittest.TestCase):
    """Ojo al año de los fixtures: tiene que seguir siendo un año CERRADO.

    `test_informa_del_avance_sobre_el_total_de_ficheros` no falsea la red, y solo puede
    permitírselo porque el ZIP del año en curso es el único que caduca. Renombrar el
    fixture al año actual pondría esa prueba a bajar 1,3 GB de verdad.
    """

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.cache = Path(self.dir.name)
        # El ZIP ya en caché: `historico()` no descarga si el fichero está.
        with zipfile.ZipFile(self.cache / "licitaciones_2025.zip", "w") as zf:
            for i in range(1, 4):
                zf.writestr(f"lote_{i}.atom", atom_vacio(i, "2025-01-01T00:00:00+01:00"))
            zf.writestr("leeme.txt", "esto no es un atom")

    def test_informa_del_avance_sobre_el_total_de_ficheros(self):
        """El total se conoce de antemano, así que la barra puede decir cuánto queda
        en lugar de solo cuánto va. Es lo que se ve durante la carga inicial."""
        fuente = FuentePLACSP("licitaciones", dir_cache=self.cache)
        with mock.patch("radar.sources.placsp.progreso.subtarea") as subtarea:
            list(fuente.historico(2025))
        self.assertEqual([c.args for c in subtarea.call_args_list],
                         [(1, 3), (2, 3), (3, 3)])

    def _zip_al_descargar(self, url, destino, **kw):
        """Descarga de mentira que deja un ZIP válido donde toca."""
        with zipfile.ZipFile(destino, "w") as zf:
            zf.writestr("lote_1.atom", atom_vacio(1, "2024-01-01T00:00:00+01:00"))
        return destino

    def test_un_fichero_de_la_cache_que_no_es_un_zip_se_vuelve_a_descargar(self):
        """Una descarga cortada deja un fichero con el nombre bueno y basura dentro. Con
        fiarse de `exists()`, eso reventaba la fuente entera veinte minutos después."""
        malo = self.cache / "licitaciones_2024.zip"
        malo.write_text("no soy un zip")

        fuente = FuentePLACSP("licitaciones", dir_cache=self.cache)
        with mock.patch("radar.sources.placsp.net.descargar_a_fichero",
                        side_effect=self._zip_al_descargar) as bajar:
            list(fuente.historico(2024))

        self.assertEqual(bajar.call_count, 1, "hay que volver a bajarlo, no reventar")
        self.assertTrue(zipfile.is_zipfile(malo), "el bueno tiene que quedar en la caché")

    def test_un_fichero_vaciado_por_icloud_se_vuelve_a_descargar(self):
        """El caso que pasó de verdad: iCloud deja el tamaño en el directorio y se lleva
        los bytes, así que abrirlo da error de E/S en lugar de un ZIP inválido."""
        (self.cache / "licitaciones_2024.zip").write_bytes(b"PK\x03\x04 con el hueco")

        fuente = FuentePLACSP("licitaciones", dir_cache=self.cache)
        with mock.patch("radar.sources.placsp.zipfile.is_zipfile",
                        side_effect=OSError("Input/output error")), \
             mock.patch("radar.sources.placsp.net.descargar_a_fichero",
                        side_effect=self._zip_al_descargar) as bajar:
            list(fuente.historico(2024))

        self.assertEqual(bajar.call_count, 1)


class TestCaducidadDelZipDelAnioEnCurso(unittest.TestCase):
    """PLACSP reescribe el ZIP del año en curso cada día.

    Sin caducidad, el `licitaciones_2026.zip` bajado en agosto se reutiliza en noviembre
    y la herramienta da por completo un año al que le faltan semanas. Y como la ingesta
    incremental solo mira hacia delante, ese hueco no lo rellena nadie: es un fallo
    silencioso, que es la peor clase.
    """

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.cache = Path(self.dir.name)
        # El año se deriva de la misma fecha que usa el código: escrito a mano, esta
        # prueba caducaría sola el 1 de enero.
        self.anio = date.today().year
        self.fuente = FuentePLACSP("licitaciones", dir_cache=self.cache)

    def _en_cache(self, anio: int, atoms: int = 3) -> Path:
        ruta = self.cache / f"licitaciones_{anio}.zip"
        with zipfile.ZipFile(ruta, "w") as zf:
            for i in range(1, atoms + 1):
                zf.writestr(f"lote_{i}.atom",
                            atom_vacio(i, f"{anio}-01-01T00:00:00+01:00"))
        return ruta

    def _envejecer(self, ruta: Path, horas: float) -> None:
        cuando = time.time() - horas * 3600
        os.utime(ruta, (cuando, cuando))

    def _bajar_uno_nuevo(self, url, destino, **kw):
        """Descarga de mentira: deja un ZIP con UN solo atom, para distinguirlo."""
        with zipfile.ZipFile(destino, "w") as zf:
            zf.writestr("lote_1.atom", atom_vacio(1, "2026-08-17T00:00:00+02:00"))
        return destino

    def _ficheros_leidos(self, anio: int) -> list:
        """Los (i, total) que reporta la barra: dicen QUÉ ZIP se ha acabado leyendo."""
        with mock.patch("radar.sources.placsp.progreso.subtarea") as subtarea:
            list(self.fuente.historico(anio))
        return [c.args for c in subtarea.call_args_list if c.args != (0, 0)]

    def test_el_zip_del_ano_en_curso_bajado_hoy_no_se_vuelve_a_pedir(self):
        self._en_cache(self.anio)
        with mock.patch("radar.sources.placsp.net.descargar_a_fichero") as bajar:
            list(self.fuente.historico(self.anio))
        bajar.assert_not_called()

    def test_el_zip_del_ano_en_curso_de_hace_dos_dias_se_vuelve_a_descargar(self):
        self._envejecer(self._en_cache(self.anio), 48)
        with mock.patch("radar.sources.placsp.net.descargar_a_fichero",
                        side_effect=self._bajar_uno_nuevo) as bajar:
            leidos = self._ficheros_leidos(self.anio)
        self.assertEqual(bajar.call_count, 1)
        self.assertEqual(leidos, [(1, 1)], "se leen las fichas del ZIP nuevo, no del viejo")

    def test_el_zip_de_un_ano_cerrado_no_caduca_nunca(self):
        """Los de 2024 y 2025 pesan 1,7 y 2,0 GB y ya no cambian: volver a pedirlos no
        traería ni una licitación nueva."""
        self._envejecer(self._en_cache(self.anio - 1), 24 * 365 * 5)
        with mock.patch("radar.sources.placsp.net.descargar_a_fichero") as bajar:
            list(self.fuente.historico(self.anio - 1))
        bajar.assert_not_called()

    def test_un_zip_caducado_pero_legible_no_se_borra_antes_de_bajar_el_nuevo(self):
        """Un ZIP viejo son 1,3 GB que YA sirven. Borrarlo antes de bajar el nuevo, y
        que la descarga falle, deja al usuario sin ningún histórico."""
        self._envejecer(self._en_cache(self.anio), 48)
        visto = {}

        def falla(url, destino, **kw):
            visto["existia"] = destino.exists()
            raise net.ErrorRed("se cortó la conexión")

        with mock.patch("radar.sources.placsp.net.descargar_a_fichero", side_effect=falla):
            leidos = self._ficheros_leidos(self.anio)
        self.assertTrue(visto["existia"], "el viejo tiene que seguir ahí mientras se baja")
        self.assertEqual(leidos, [(1, 3), (2, 3), (3, 3)], "se sigue con el viejo")

    def test_si_falla_refrescar_el_ano_en_curso_se_avisa_pero_no_se_aborta(self):
        """La etapa no puede caerse por no poder refrescar algo que ya está: si se
        propagara, una carga que trajo todo lo que había diría «alguna fuente falló»."""
        self._envejecer(self._en_cache(self.anio), 48)
        with mock.patch("radar.sources.placsp.net.descargar_a_fichero",
                        side_effect=net.ErrorRed("timeout tras 4 intentos")):
            with self.assertLogs("radar.sources.placsp", "WARNING") as registro:
                list(self.fuente.historico(self.anio))
        self.assertIn("Se sigue con el que ya había", "\n".join(registro.output))

    def test_un_404_al_refrescar_no_borra_el_historico_que_ya_teniamos(self):
        """PLACSP puede retirar el ZIP del año en curso a mitad de año."""
        ruta = self._en_cache(self.anio)
        self._envejecer(ruta, 48)
        with mock.patch("radar.sources.placsp.net.descargar_a_fichero",
                        side_effect=net.ErrorRed("no existe", codigo=404)):
            leidos = self._ficheros_leidos(self.anio)
        self.assertEqual(leidos, [(1, 3), (2, 3), (3, 3)])
        self.assertTrue(zipfile.is_zipfile(ruta))

    def test_un_zip_ilegible_que_tampoco_se_puede_descargar_si_deja_fallar_el_ano(self):
        """Aquí no hay nada que conservar, así que el error tiene que subir: es lo que
        permite al pipeline distinguir «ese año no existe» de una avería."""
        (self.cache / f"licitaciones_{self.anio}.zip").write_text("no soy un zip")
        with mock.patch("radar.sources.placsp.net.descargar_a_fichero",
                        side_effect=net.ErrorRed("se cortó")):
            with self.assertRaises(net.ErrorRed):
                list(self.fuente.historico(self.anio))

    def test_un_mtime_del_futuro_no_se_lee_como_caducado(self):
        """Un reloj mal puesto o una copia restaurada dan una antigüedad negativa."""
        self._envejecer(self._en_cache(self.anio), -48)
        with mock.patch("radar.sources.placsp.net.descargar_a_fichero") as bajar:
            list(self.fuente.historico(self.anio))
        bajar.assert_not_called()

    def test_el_ano_en_curso_se_decide_con_la_fecha_de_hoy(self):
        self.assertTrue(placsp._es_anio_en_curso(2026, date(2026, 3, 1)))
        self.assertFalse(placsp._es_anio_en_curso(2025, date(2026, 1, 1)))

    def test_el_umbral_es_la_unica_palanca(self):
        """Que no haya un plazo escrito por duplicado en otro sitio."""
        self._envejecer(self._en_cache(self.anio), 1)
        with mock.patch.object(placsp, "HORAS_CADUCIDAD_ANIO_EN_CURSO", 0), \
             mock.patch("radar.sources.placsp.net.descargar_a_fichero",
                        side_effect=self._bajar_uno_nuevo) as bajar:
            list(self.fuente.historico(self.anio))
        self.assertEqual(bajar.call_count, 1)


class TestDondeVaLaCache(unittest.TestCase):
    def test_los_zip_van_a_la_cache_de_los_datos_y_no_junto_al_codigo(self):
        """En la app empaquetada el código vive dentro del .app: los ZIP anuales acababan
        dentro del bundle y el diagnóstico los buscaba en otro sitio."""
        from radar import rutas
        self.assertEqual(FuentePLACSP("agregadas").dir_cache, rutas.CACHE)


class TestAgregadas(unittest.TestCase):
    """El feed de plataformas agregadas no publica NUNCA la fecha de adjudicación (0 de
    144.819 adjudicaciones en la base). Sin ella no hay `fecha_fin_prevista`; con la
    formalización del contrato y la duración, sí una estimada. Entrada real de 2025."""

    @classmethod
    def setUpClass(cls):
        datos = (FIXTURES / "placsp_agregadas_muestra.atom").read_bytes()
        cls.lic = parsear_atom(datos, "agregadas")[0][0]

    def test_no_trae_adjudicacion_pero_si_formalizacion_y_anuncio(self):
        self.assertIsNone(self.lic.fecha_adjudicacion)
        self.assertEqual(self.lic.fecha_formalizacion, "2025-12-31T00:00:00")
        self.assertEqual(self.lic.fecha_anuncio_adjudicacion, "2025-12-04T00:00:00")

    def test_la_fecha_de_fin_es_estimada_desde_la_formalizacion(self):
        self.assertIsNone(self.lic.fecha_fin_prevista)
        self.assertEqual((self.lic.fecha_fin_estimada, self.lic.fin_origen, self.lic.fin_base),
                         ("2028-12-31", "estimada", "formalizacion:2025-12-31"))


if __name__ == "__main__":
    unittest.main()


class TestHuecoPorTope(unittest.TestCase):
    """Con cursor, llegar al tope de páginas sin cruzarlo escribía igual el cursor nuevo
    y el tramo de en medio se perdía para siempre. Ahora se trae de los ZIP mensuales."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.paginas = 0
        self.zips = []

    def _descargar_falso(self, url, **kw):
        self.paginas += 1
        updated = f"2026-12-{20 - self.paginas:02d}T03:00:00+01:00"
        return atom_vacio(self.paginas, updated), {}, 200

    def _zip_falso(self, url, destino, **kw):
        self.zips.append(url.rsplit("_", 1)[-1])
        with zipfile.ZipFile(destino, "w") as zf:
            zf.writestr("a.atom", (FIXTURES / "placsp_muestra.atom").read_bytes())

    def _consumir(self, fuente, cursor):
        with mock.patch("radar.sources.placsp.net.descargar", self._descargar_falso), \
                mock.patch("radar.sources.placsp.net.descargar_a_fichero", self._zip_falso):
            return list(fuente.incremental(cursor, hoy=date(2026, 12, 19)))

    def test_se_cierra_con_los_zip_mensuales(self):
        f = FuentePLACSP("licitaciones", max_paginas=3, dir_cache=Path(self.dir.name))
        lics = self._consumir(f, "2026-11-25T20:15:26.312+01:00")
        self.assertEqual(self.paginas, 3)
        self.assertEqual(self.zips, ["202611.zip", "202612.zip"])
        self.assertTrue(lics, "trae lo de los ZIP")
        self.assertEqual(f.cursor_nuevo(), "2026-12-19T03:00:00+01:00")

    def test_si_alcanza_el_cursor_no_pide_zip(self):
        f = FuentePLACSP("licitaciones", max_paginas=3, dir_cache=Path(self.dir.name))
        self._consumir(f, "2026-12-17T03:00:00+01:00")
        self.assertEqual(self.paginas, 3)
        self.assertEqual(self.zips, [], "cruzó el cursor justo en la última página")

    def test_si_falla_un_zip_el_cursor_no_avanza(self):
        def roto(url, destino, **kw):
            raise net.ErrorRed("se cortó")
        f = FuentePLACSP("licitaciones", max_paginas=2, dir_cache=Path(self.dir.name))
        with mock.patch("radar.sources.placsp.net.descargar", self._descargar_falso), \
                mock.patch("radar.sources.placsp.net.descargar_a_fichero", roto):
            with self.assertRaises(net.ErrorRed):
                list(f.incremental("2026-11-25T00:00:00+01:00", hoy=date(2026, 12, 19)))

    def test_un_mes_sin_zip_se_salta(self):
        def no_existe(url, destino, **kw):
            raise net.ErrorRed("404", codigo=404)
        f = FuentePLACSP("licitaciones", max_paginas=2, dir_cache=Path(self.dir.name))
        with mock.patch("radar.sources.placsp.net.descargar", self._descargar_falso), \
                mock.patch("radar.sources.placsp.net.descargar_a_fichero", no_existe):
            list(f.incremental("2026-11-25T00:00:00+01:00", hoy=date(2026, 12, 19)))


class TestFechas(unittest.TestCase):
    def test_cambio_de_hora(self):
        """Como texto, 02:30+02:00 parecía posterior a 02:00+01:00, que es más tarde."""
        self.assertTrue(placsp.ya_visto("2026-10-25T02:30:00+02:00",
                                        "2026-10-25T02:00:00+01:00"))
        self.assertFalse(placsp.ya_visto("2026-10-25T02:30:00+01:00",
                                         "2026-10-25T02:00:00+01:00"))

    def test_meses(self):
        self.assertEqual(placsp.meses_entre("2026-11-30T20:15:26.312+01:00", date(2027, 1, 3)),
                         ["202611", "202612", "202701"])


class TestVariasAdjudicaciones(unittest.TestCase):
    """Solo se leía el primer `TenderResult`: el 15 % de las entradas adjudicadas tienen
    más de uno, y a veces el primero es un lote desierto."""

    def test_todas_las_ganadoras_e_importe_por_lote(self):
        r = placsp.resumir_adjudicaciones([
            {"lote": "1", "adjudicatario": None, "importe": None, "fecha": None,
             "formalizacion": None, "resultado": "4"},
            {"lote": "2", "adjudicatario": "ACME, S.L.", "importe": "1000",
             "fecha": "2026-11-02", "formalizacion": None, "resultado": "8"},
            {"lote": "3", "adjudicatario": "Beta SA", "importe": "500",
             "fecha": "2026-11-01", "formalizacion": "2026-11-20", "resultado": "8"},
        ])
        self.assertEqual(r["adjudicatario"], "ACME, S.L. · Beta SA")
        self.assertEqual(r["importe_adjudicacion"], 1500)
        self.assertEqual(r["fecha_adjudicacion"], "2026-11-01")
        self.assertEqual(r["fecha_formalizacion"], "2026-11-20")

    def test_acuerdo_marco_no_multiplica_el_importe(self):
        """Veinte empresas en el mismo lote repiten el importe del lote."""
        r = placsp.resumir_adjudicaciones([
            {"lote": "1", "adjudicatario": f"Empresa {i}", "importe": "90000",
             "fecha": "2026-11-01", "formalizacion": None, "resultado": "8"}
            for i in range(20)
        ])
        self.assertEqual(r["importe_adjudicacion"], 90000)
        self.assertEqual(len(r["adjudicatario"].split(" · ")), 20)

    def test_en_el_atom_real(self):
        """Se duplica el resultado de una entrada real con otra ganadora y otro lote."""
        import re
        texto = (FIXTURES / "placsp_muestra.atom").read_text(encoding="utf-8")
        m = re.search(r"<cac:TenderResult>.*?</cac:TenderResult>", texto, re.S)
        self.assertIsNotNone(m)
        otro = re.sub(r"(<cac:WinningParty>.*?<cbc:Name>)[^<]*", r"\1OTRA EMPRESA SL",
                      m.group(0), count=1, flags=re.S)
        texto = texto[:m.end()] + otro + texto[m.end():]
        lics, _, _ = parsear_atom(texto.encode("utf-8"), "licitaciones")
        con_dos = [l for l in lics if l.adjudicatario and " · " in l.adjudicatario]
        self.assertEqual(len(con_dos), 1)
        self.assertTrue(con_dos[0].adjudicatario.endswith(" · OTRA EMPRESA SL"))
        self.assertEqual(len(con_dos[0].raw["adjudicaciones"]), 2)
