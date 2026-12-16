"""Cruce por hora y epicentro con USGS, GFZ y PTWC (solo agregan el enlace en "Fuente")."""
import unittest
from datetime import timedelta

from .helpers import COQUIMBO, T0, event
import collect


def catalog_item(seconds=0, dlat=0.0, url="https://x.test/1"):
    return {"time": T0 + timedelta(seconds=seconds), "lat": COQUIMBO[0] + dlat, "lon": COQUIMBO[1], "url": url}


class CruceUSGS(unittest.TestCase):
    def match(self, items, **extra):
        e = event(**extra)
        collect.apply_usgs_to_chile([e], items)
        return e["usgs_url"]

    def test_cerca_en_hora_y_lugar(self):
        self.assertEqual(self.match([catalog_item(30, 0.3)]), "https://x.test/1")

    def test_fuera_de_la_ventana_de_tiempo(self):
        self.assertIsNone(self.match([catalog_item(91)]))

    def test_demasiado_lejos(self):
        self.assertIsNone(self.match([catalog_item(10, 2.0)]))

    def test_gana_el_mas_cercano_en_hora(self):
        self.assertEqual(self.match([catalog_item(60, url="lejos"), catalog_item(-5, url="cerca")]), "cerca")

    def test_solo_se_aplica_a_sismos_del_csn(self):
        self.assertIsNone(self.match([catalog_item()], source="usgs"))

    def test_normalizacion_de_features(self):
        features = [
            {"properties": {"time": 1792670400000, "url": "u"}, "geometry": {"coordinates": [-71, -30, 10]}},
            {"properties": {"time": None, "url": "u"}, "geometry": {"coordinates": [-71, -30]}},
            {"properties": {"time": 1, "url": "u"}, "geometry": None},
        ]
        items = collect.usgs_items_from_features(features)
        self.assertEqual(items, [{"time": T0, "lon": -71, "lat": -30, "url": "u"}])


class CruceGFZ(unittest.TestCase):
    def match(self, items):
        e = event()
        collect.apply_gfz([e], items)
        return e["gfz_url"]

    def test_coincide(self):
        self.assertEqual(self.match([catalog_item(-45)]), "https://x.test/1")

    def test_no_coincide_en_hora(self):
        self.assertIsNone(self.match([catalog_item(120)]))

    def test_no_coincide_en_lugar(self):
        self.assertIsNone(self.match([catalog_item(0, 3.0)]))

    def test_evento_sin_coordenadas(self):
        e = event(lat=None)
        collect.apply_gfz([e], [catalog_item()])
        self.assertIsNone(e["gfz_url"])


class CrucePTWC(unittest.TestCase):
    def bulletin(self, origin_seconds=None, issued_minutes=30, dlat=0.0, url="https://ptwc.test/1"):
        return {
            "url": url, "lat": COQUIMBO[0] + dlat, "lon": COQUIMBO[1],
            "origin_time": (T0 + timedelta(seconds=origin_seconds)).isoformat() if origin_seconds is not None else None,
            "issue_time": (T0 + timedelta(minutes=issued_minutes)).isoformat().replace("+00:00", "Z"),
        }

    def match(self, bulletins):
        e = event()
        collect.apply_ptwc([e], bulletins)
        return e["ptwc_url"]

    def test_por_hora_de_origen(self):
        self.assertEqual(self.match([self.bulletin(origin_seconds=-120)]), "https://ptwc.test/1")

    def test_hora_de_origen_fuera_de_tolerancia(self):
        self.assertIsNone(self.match([self.bulletin(origin_seconds=200)]))

    def test_sin_hora_de_origen_usa_la_de_emision(self):
        self.assertEqual(self.match([self.bulletin(issued_minutes=75)]), "https://ptwc.test/1")

    def test_boletin_emitido_antes_del_sismo(self):
        self.assertIsNone(self.match([self.bulletin(issued_minutes=-5)]))

    def test_boletin_emitido_demasiado_despues(self):
        self.assertIsNone(self.match([self.bulletin(issued_minutes=91)]))

    def test_demasiado_lejos(self):
        self.assertIsNone(self.match([self.bulletin(origin_seconds=0, dlat=3.0)]))

    def test_gana_el_mas_cercano(self):
        self.assertEqual(self.match([self.bulletin(origin_seconds=150, url="lejos"), self.bulletin(origin_seconds=20, url="cerca")]), "cerca")
