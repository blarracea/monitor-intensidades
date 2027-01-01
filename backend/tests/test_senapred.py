"""Cruce de sismos chilenos con los reportes de SENAPRED. Varios casos reproducen errores que ya ocurrieron."""
import unittest
from datetime import timedelta
from unittest import mock

from .helpers import COQUIMBO, T0, event, point
import collect


class ArchivoSenapred(unittest.TestCase):
    def run_match(self, events, candidates, magnitude=4.6, coords=COQUIMBO):
        report = {"magnitude": magnitude, "points": [{"comuna": "Coquimbo", "region": "Coquimbo", "intensity": 4}]}
        with mock.patch.object(collect.csn, "fetch_senapred_seismic_events", return_value=candidates), \
             mock.patch.object(collect.csn, "fetch_senapred_report", return_value=report), \
             mock.patch.object(collect.comuna_coords, "get_coords", return_value=coords), \
             mock.patch("builtins.print"):
            collect.enrich_with_senapred_archive(events)
        return events

    def candidate(self, minutes, url="https://senapred.test/a"):
        return {"url": url, "local_time": T0 + timedelta(minutes=minutes)}

    def test_reporte_pocos_minutos_despues_se_asocia(self):
        [e] = self.run_match([event()], [self.candidate(5)])
        self.assertEqual(e["intensity_source"], "csn")
        self.assertEqual(e["senapred_url"], "https://senapred.test/a")
        self.assertIn("senapred_match_time", e)

    def test_reporte_anterior_al_sismo_no_se_asocia(self):
        # Quintero, 22-10-2026: un M3.1 ocurrido 9 min DESPUES del reporte de un M5.2 se quedo con ese reporte.
        [e] = self.run_match([event()], [self.candidate(-9)])
        self.assertIsNone(e["intensity_source"])

    def test_reporte_horas_despues_no_se_asocia(self):
        # 23-09-2026: el reporte de un M4.4 se pego a sismos de 4-5 horas despues.
        [e] = self.run_match([event()], [self.candidate(240)])
        self.assertIsNone(e["intensity_source"])

    def test_limites_de_la_ventana(self):
        for minutes, matches in [(-1, True), (-2, False), (20, True), (21, False)]:
            with self.subTest(minutes=minutes):
                [e] = self.run_match([event()], [self.candidate(minutes)])
                self.assertEqual(e["intensity_source"] == "csn", matches)

    def test_magnitud_muy_distinta_no_se_asocia(self):
        [e] = self.run_match([event(magnitude=2.9)], [self.candidate(5)], magnitude=4.4)
        self.assertIsNone(e["intensity_source"])

    def test_reporte_con_dueno_no_se_reusa(self):
        owner = event(id="csn:dueno", intensity_source="csn", senapred_url="https://senapred.test/a")
        _, other = self.run_match([owner, event(minutes=2, id="csn:otro")], [self.candidate(5)])
        self.assertIsNone(other["intensity_source"])

    def test_comunas_lejos_del_epicentro_no_se_asocian(self):
        # 24-09-2026: el reporte de Illapel se pego a un M3.3 frente a Navidad, a 259 km de la comuna mas cercana.
        [e] = self.run_match([event(magnitude=3.8)], [self.candidate(5)], magnitude=3.8, coords=(COQUIMBO[0] - 2.3, COQUIMBO[1]))
        self.assertIsNone(e["intensity_source"])

    def test_sismos_fuera_de_chile_ni_consultan(self):
        with mock.patch.object(collect.csn, "fetch_senapred_seismic_events") as fetch:
            collect.enrich_with_senapred_archive([event(source="usgs", place="Honshu, Japan")])
        fetch.assert_not_called()

    def test_si_senapred_esta_caido_no_revienta(self):
        e = event()
        with mock.patch.object(collect.csn, "fetch_senapred_seismic_events", side_effect=RuntimeError("caido")), mock.patch("builtins.print"):
            collect.enrich_with_senapred_archive([e])
        self.assertIsNone(e["intensity_source"])


class UnSoloDuenoPorReporte(unittest.TestCase):
    url = "https://senapred.test/a"

    def owned(self, id, match_minutes=None, minutes=0):
        extra = {"intensity_source": "csn", "senapred_url": self.url, "dyfi_points": [point()]}
        if match_minutes is not None:
            extra["senapred_match_time"] = (T0 + timedelta(minutes=match_minutes)).isoformat()
        return event(id=id, minutes=minutes, **extra)

    def test_el_enlace_directo_del_csn_gana(self):
        direct, guessed = self.owned("directo"), self.owned("adivinado", match_minutes=4)
        self.assertEqual(collect.enforce_single_report_owner([guessed, direct]), 1)
        self.assertEqual(direct["intensity_source"], "csn")
        self.assertIsNone(guessed["intensity_source"])
        self.assertEqual(guessed["dyfi_points"], [])
        self.assertNotIn("senapred_match_time", guessed)

    def test_entre_adivinados_gana_el_mas_cercano_en_hora(self):
        near, far = self.owned("cerca", match_minutes=4), self.owned("lejos", match_minutes=4, minutes=-14)
        collect.enforce_single_report_owner([far, near])
        self.assertEqual(near["intensity_source"], "csn")
        self.assertIsNone(far["intensity_source"])

    def test_dos_enlaces_directos_se_respetan(self):
        events = [self.owned("a"), self.owned("b")]
        self.assertEqual(collect.enforce_single_report_owner(events), 0)


class ConservarReporteGuardado(unittest.TestCase):
    def preserve(self, current, stored, others=()):
        events = [current, *others]
        with mock.patch.object(collect.storage, "load_day", return_value=[stored]):
            collect.preserve_existing_csn_data(events)
        return current

    def stored(self, match_minutes=None, points=None):
        extra = {"intensity_source": "csn", "senapred_url": "https://senapred.test/a", "dyfi_points": points or [point()]}
        if match_minutes is not None:
            extra["senapred_match_time"] = (T0 + timedelta(minutes=match_minutes)).isoformat()
        return event(**extra)

    def test_se_conserva_cuando_el_csn_ya_no_lo_lista(self):
        self.assertEqual(self.preserve(event(), self.stored())["intensity_source"], "csn")

    def test_se_descarta_si_el_csn_reviso_la_hora(self):
        self.assertIsNone(self.preserve(event(minutes=150), self.stored(match_minutes=5))["intensity_source"])

    def test_se_descarta_si_los_puntos_quedan_lejos(self):
        far = [point(lat=-41.0)]
        self.assertIsNone(self.preserve(event(), self.stored(points=far))["intensity_source"])

    def test_se_descarta_si_otro_sismo_ya_tiene_el_reporte(self):
        owner = event(id="csn:2", intensity_source="csn", senapred_url="https://senapred.test/a")
        self.assertIsNone(self.preserve(event(), self.stored(), others=[owner])["intensity_source"])


class PuntosDeIntensidad(unittest.TestCase):
    entry = {"comuna": "X", "region": "Y", "intensity": 3}

    def build(self, coords, magnitude=4.0):
        with mock.patch.object(collect.comuna_coords, "get_coords", return_value=coords), mock.patch("builtins.print"):
            return collect._build_intensity_point(self.entry, event(magnitude=magnitude))

    def test_comuna_cercana(self):
        self.assertEqual(self.build(COQUIMBO)["intensity"], 3)

    def test_comuna_sin_coordenadas(self):
        self.assertIsNone(self.build(None))

    def test_comuna_mal_geocodificada(self):
        self.assertIsNone(self.build((-53.1, -70.9)))

    def test_radio_maximo_segun_magnitud(self):
        self.assertEqual(collect._max_intensity_distance_km(1.0), 150)
        self.assertEqual(collect._max_intensity_distance_km(3.0), 360)
        self.assertEqual(collect._max_intensity_distance_km(9.0), 700)
        self.assertEqual(collect._max_intensity_distance_km(None), 700)


class DuenoYaGuardado(unittest.TestCase):
    """19-12-2026, Pichidangui: el M3.0 de las 11:45 se quedo con el reporte del M4.3 de las 11:38."""

    url = "https://senapred.test/pichidangui"

    def big(self):
        return event(id="csn:m43", magnitude=4.3, intensity_source="csn", senapred_url=self.url, dyfi_points=[point()])

    def small(self, **extra):
        return event(id="csn:m30", minutes=7, magnitude=3.0, **extra)

    def test_se_lee_la_magnitud_sin_el_de(self):
        for text, expected in [("la magnitud del sismo fue 4.3 y se localizó", 4.3), ("La magnitud del sismo fue de 4.6.", 4.6),
                               ("la magnitud del sismo fue de 5,1", 5.1), ("sin dato", None)]:
            with self.subTest(text=text):
                self.assertEqual(collect.csn._parse_magnitude_sentence(text), expected)

    def test_no_toma_el_reporte_de_un_sismo_guardado(self):
        e = self.small()
        candidate = {"url": self.url, "local_time": T0 + timedelta(minutes=8)}
        report = {"magnitude": None, "points": [{"comuna": "Coquimbo", "region": "Coquimbo", "intensity": 4}]}
        with mock.patch.object(collect.csn, "fetch_senapred_seismic_events", return_value=[candidate]), \
             mock.patch.object(collect.csn, "fetch_senapred_report", return_value=report), \
             mock.patch.object(collect.comuna_coords, "get_coords", return_value=COQUIMBO), \
             mock.patch.object(collect.storage, "load_day", return_value=[self.big()]):
            collect.enrich_with_senapred_archive([e])
        self.assertIsNone(e["intensity_source"])

    def test_no_conserva_un_match_adivinado_de_reporte_ajeno(self):
        e = self.small()
        wrong = self.small(intensity_source="csn", senapred_url=self.url, dyfi_points=[point()],
                           senapred_match_time=(T0 + timedelta(minutes=8)).isoformat())
        with mock.patch.object(collect.storage, "load_day", return_value=[self.big(), wrong]):
            collect.preserve_existing_csn_data([e])
        self.assertIsNone(e["intensity_source"])
