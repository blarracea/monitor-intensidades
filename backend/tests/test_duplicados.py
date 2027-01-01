"""Sismos de frontera: USGS los nombra por el pais vecino y salian repetidos junto al del CSN."""
import unittest

from .helpers import event
import collect

DAY = "2026-10-22"


def usgs(id="us1", minutes=0, lat=-29.95, lon=-71.20, **extra):
    extra.setdefault("url", "https://usgs.test/" + id)
    return event(id=id, minutes=minutes, lat=lat, lon=lon, place="50 km WNW of X, Argentina", source="usgs", **extra)


class QuitarCopiasDeUSGS(unittest.TestCase):
    def setUp(self):
        for day in ("2026-10-21", DAY, "2026-10-23"):
            collect.storage.save_day(day, [])

    tearDown = setUp

    def run_dedup(self, *events):
        collect.storage.save_day(DAY, list(events))
        removed = collect.remove_usgs_duplicates({DAY})
        return removed, {e["id"]: e for e in collect.storage.load_day(DAY)}

    def test_queda_el_del_csn_con_enlace_a_usgs(self):
        removed, kept = self.run_dedup(event(), usgs())
        self.assertEqual((removed, list(kept)), (1, ["csn:1"]))
        self.assertEqual(kept["csn:1"]["usgs_url"], "https://usgs.test/us1")

    def test_sismos_distintos_se_respetan(self):
        removed, kept = self.run_dedup(event(), usgs(minutes=3), usgs(id="us2", lat=-33.0))
        self.assertEqual((removed, len(kept)), (0, 3))

    def test_sin_sismo_del_csn_no_se_borra_nada(self):
        self.assertEqual(self.run_dedup(usgs())[0], 0)

    def test_una_replica_cercana_no_se_borra(self):
        main = event(usgs_url="https://usgs.test/us1")
        removed, kept = self.run_dedup(main, usgs(id="replica", minutes=1))
        self.assertEqual((removed, len(kept)), (0, 2))

    def test_copia_guardada_en_el_dia_vecino(self):
        late = usgs()
        late["time"] = "2026-10-21T23:59:50+00:00"
        midnight = event()
        midnight["time"] = "2026-10-22T00:00:05+00:00"
        collect.storage.save_day("2026-10-21", [late])
        collect.storage.save_day(DAY, [midnight])
        self.assertEqual(collect.remove_usgs_duplicates({DAY}), 1)
        self.assertEqual(collect.storage.load_day("2026-10-21"), [])
