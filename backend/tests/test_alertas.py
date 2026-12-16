"""Conteo de fallas seguidas por fuente y apertura del Issue (con `gh` simulado)."""
import json
import unittest
from unittest import mock

from . import helpers  # noqa: F401
import alerts
import health


class ConteoDeFallas(unittest.TestCase):
    def setUp(self):
        health.reset()
        health.state_file().unlink(missing_ok=True)

    tearDown = setUp

    def test_se_acumulan_entre_corridas(self):
        for expected in (1, 2, 3):
            health.fail("usgs", TimeoutError("lento"))
            self.assertEqual(health.save()["usgs"], {"failures": expected, "last_error": "TimeoutError: lento"})

    def test_un_exito_reinicia_el_conteo(self):
        health.fail("usgs", "caido")
        health.save()
        health.ok("usgs")
        self.assertNotIn("usgs", health.save())

    def test_falla_parcial_no_cuenta(self):
        health.fail("bluesky", "una palabra clave fallo")
        health.ok("bluesky")
        self.assertNotIn("bluesky", health.save())

    def test_fuente_no_consultada_conserva_su_conteo(self):
        health.fail("gfz", "caido")
        health.save()
        self.assertEqual(health.save()["gfz"]["failures"], 1)


@mock.patch("builtins.print")
class AperturaDeIssues(unittest.TestCase):
    def run_alerts(self, state, open_issues=()):
        calls = []

        def fake_gh(*args):
            calls.append(args)
            return json.dumps(list(open_issues)) if args[:2] == ("issue", "list") else "https://example.test/issues/1"

        with mock.patch.object(health, "load", return_value=state), mock.patch.object(alerts, "gh", side_effect=fake_gh):
            alerts.main()
        return [c for c in calls if c[:2] == ("issue", "create")], calls

    def test_bajo_el_umbral_no_llama_a_github(self, _):
        created, calls = self.run_alerts({"usgs": {"failures": 4, "last_error": "x"}})
        self.assertEqual(calls, [])

    def test_en_el_umbral_abre_un_issue(self, _):
        created, _calls = self.run_alerts({"usgs": {"failures": 5, "last_error": "Read timed out"}})
        self.assertEqual(len(created), 1)
        self.assertIn("Fuente caída: USGS (5 fallas seguidas)", created[0])
        self.assertIn("Read timed out", created[0][-1])

    def test_con_issue_abierto_no_repite(self, _):
        created, _calls = self.run_alerts({"usgs": {"failures": 40}}, [{"number": 7, "body": alerts.marker("usgs")}])
        self.assertEqual(created, [])

    def test_issue_de_otra_fuente_no_bloquea(self, _):
        created, _calls = self.run_alerts({"csn": {"failures": 6}}, [{"number": 7, "body": alerts.marker("usgs")}])
        self.assertEqual(len(created), 1)
