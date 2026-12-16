import unittest

from . import helpers  # noqa: F401
import collect


class BuildEventRecord(unittest.TestCase):
    def build(self, dyfi=None, **props):
        properties = {"time": 1792670400000, "updated": 1792670460000, "place": "Tacna, Peru", "mag": 4.2,
                      "magType": "mb", "url": "https://example.test/e"}
        properties.update(props)
        feature = {"id": "us123", "properties": properties, "geometry": {"coordinates": [-70.2, -18.0, 35.5]}}
        return collect.build_event_record(feature, dyfi or [])

    def test_campos_basicos(self):
        r = self.build()
        self.assertEqual((r["id"], r["source"], r["lat"], r["lon"], r["depth_km"]), ("us123", "usgs", -18.0, -70.2, 35.5))
        self.assertEqual((r["magnitude"], r["mag_type"], r["place"], r["url"]), (4.2, "mb", "Tacna, Peru", "https://example.test/e"))

    def test_horas_en_utc(self):
        r = self.build()
        self.assertEqual(r["time"], "2026-10-22T12:00:00+00:00")
        self.assertEqual(r["updated"], "2026-10-22T12:01:00+00:00")

    def test_relevancia(self):
        cases = [({"mag": 4.9}, False), ({"mag": 5.0}, True), ({"mag": 3.0, "tsunami": 1}, True),
                 ({"mag": 3.0, "felt": 49}, False), ({"mag": 3.0, "felt": 50}, True), ({"mag": None}, False)]
        for props, expected in cases:
            with self.subTest(props=props):
                self.assertIs(self.build(**props)["relevant"], expected)

    def test_con_dyfi(self):
        points = [{"lat": 1, "lon": 2, "intensity": 3}]
        r = self.build(dyfi=points)
        self.assertEqual(r["intensity_source"], "usgs_dyfi")
        self.assertEqual(r["dyfi_points"], points)

    def test_sin_dyfi(self):
        self.assertIsNone(self.build()["intensity_source"])

    def test_campos_nulos(self):
        r = self.build(place=None, felt=None)
        self.assertEqual((r["place"], r["felt_reports"]), ("", 0))

    def test_enlaces_parten_vacios(self):
        r = self.build()
        for key in ["senapred_url", "csn_informe_url", "usgs_url", "gfz_url", "ptwc_url"]:
            self.assertIsNone(r[key], key)
