import unittest
from unittest import mock

from . import helpers  # noqa: F401  (configura sys.path)
import collect


class IsChileEvent(unittest.TestCase):
    def test_lugares_chilenos(self):
        for place in ["20 km W of Coquimbo, Chile", "OFF THE COAST OF CENTRAL CHILE", "Chile-Argentina border region", "chile"]:
            self.assertTrue(collect.is_chile_event(place), place)

    def test_lugares_de_otros_paises(self):
        for place in ["73 km ENE of Dingxi, China", "Honshu, Japan", "Tacna, Peru", "Mendoza, Argentina"]:
            self.assertFalse(collect.is_chile_event(place), place)

    def test_sin_lugar(self):
        self.assertFalse(collect.is_chile_event(None))
        self.assertFalse(collect.is_chile_event(""))

    @unittest.expectedFailure
    def test_chilecito_es_argentina(self):
        # Error conocido: el filtro busca "chile" como parte del texto, y Chilecito (La Rioja, Argentina) lo contiene.
        # Un sismo de USGS ahi se descarta como chileno y, como el CSN no lo trae, no aparece en el mapa.
        # Quitar @expectedFailure cuando se corrija is_chile_event.
        self.assertFalse(collect.is_chile_event("15 km N of Chilecito, Argentina"))


class DeduplicacionEnMain(unittest.TestCase):
    """USGS tambien trae los sismos de Chile: main() debe descartarlos para no duplicar los del CSN."""

    def feature(self, id, place):
        return {"id": id, "geometry": {"coordinates": [-71.0, -30.0, 40]},
                "properties": {"place": place, "mag": 5.1, "time": 1792670400000, "updated": 1792670400000, "url": "https://example.test/" + id}}

    def test_solo_entran_los_de_fuera_de_chile(self):
        features = [self.feature("us1", "20 km W of Coquimbo, Chile"), self.feature("us2", "Tacna, Peru")]
        csn_event = helpers.event(id="csn:abc")
        saved = []
        with mock.patch.object(collect.usgs, "fetch_events", return_value=features), \
             mock.patch.object(collect, "collect_chile_events", return_value=[csn_event]), \
             mock.patch.object(collect, "enrich_with_senapred_archive"), \
             mock.patch.object(collect, "enrich_with_gfz"), \
             mock.patch.object(collect, "enrich_with_ptwc"), \
             mock.patch.object(collect, "collect_social_mentions"), \
             mock.patch.object(collect, "collect_live_mentions"), \
             mock.patch.object(collect.storage, "upsert_events", side_effect=saved.extend), \
             mock.patch.object(collect.storage, "update_index"), \
             mock.patch("builtins.print"):
            collect.main()
        self.assertEqual(sorted(e["id"] for e in saved), ["csn:abc", "us2"])

    def test_si_usgs_falla_chile_se_guarda_igual(self):
        saved = []
        with mock.patch.object(collect.usgs, "fetch_events", side_effect=TimeoutError("lento")), \
             mock.patch.object(collect, "collect_chile_events", return_value=[helpers.event(id="csn:abc")]), \
             mock.patch.object(collect, "enrich_with_senapred_archive"), \
             mock.patch.object(collect, "enrich_with_gfz"), \
             mock.patch.object(collect, "enrich_with_ptwc"), \
             mock.patch.object(collect, "collect_social_mentions"), \
             mock.patch.object(collect, "collect_live_mentions"), \
             mock.patch.object(collect.storage, "upsert_events", side_effect=saved.extend), \
             mock.patch.object(collect.storage, "update_index"), \
             mock.patch("builtins.print"):
            collect.main()
        self.assertEqual([e["id"] for e in saved], ["csn:abc"])
