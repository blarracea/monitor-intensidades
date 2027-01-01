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


class QuitarCodigosAntiguosDeUSGS(unittest.TestCase):
    """02-12-2026, Adak: quedaron guardados el codigo provisorio (aka...) y el definitivo (us...)."""

    def setUp(self):
        collect.storage.save_day(DAY, [])

    tearDown = setUp

    def feature(self, id="us1", ids=",us1,aka1,"):
        return {"id": id, "properties": {"ids": ids, "time": 1792670400000}}

    def run_dedup(self, features, *events):
        collect.storage.save_day(DAY, list(events))
        removed = collect.remove_usgs_aliases(features)
        return removed, [e["id"] for e in collect.storage.load_day(DAY)]

    def test_se_borra_el_codigo_antiguo(self):
        self.assertEqual(self.run_dedup([self.feature()], usgs(), usgs(id="aka1")), (1, ["us1"]))

    def test_no_se_borra_si_el_vigente_no_esta_guardado(self):
        self.assertEqual(self.run_dedup([self.feature()], usgs(id="aka1")), (0, ["aka1"]))

    def test_se_borra_si_el_vigente_esta_enlazado_a_un_sismo_del_csn(self):
        main = event(usgs_url="https://usgs.test/us1")
        self.assertEqual(self.run_dedup([self.feature()], main, usgs(id="aka1")), (1, ["csn:1"]))

    def test_sismos_sin_codigos_en_comun_se_respetan(self):
        removed, kept = self.run_dedup([self.feature(ids=",us1,")], usgs(), usgs(id="us2"))
        self.assertEqual((removed, len(kept)), (0, 2))

    def test_un_codigo_que_sigue_vigente_no_se_borra(self):
        features = [self.feature(), self.feature(id="aka1", ids=",aka1,")]
        self.assertEqual(self.run_dedup(features, usgs(), usgs(id="aka1"))[0], 0)
