"""Modulos de backend/sources/, con requests y Playwright simulados."""
import os
import sys
import types
import unittest
from datetime import datetime, timezone
from unittest import mock

from .helpers import T0
import requests
from sources import bluesky, csn, gfz, mastodon, ptwc, social, usgs


def response(status=200, json=None, text="", content=b""):
    r = mock.Mock(status_code=status, text=text, content=content)
    r.json.return_value = json
    r.raise_for_status.side_effect = requests.HTTPError(str(status)) if status >= 400 else None
    return r


class USGS(unittest.TestCase):
    @mock.patch("time.sleep")
    def test_reintenta_ante_timeout(self, _):
        ok = response(json={"features": [{"id": "a"}]})
        with mock.patch("requests.get", side_effect=[requests.Timeout(), ok]) as get:
            bbox = dict(minlatitude=-90, maxlatitude=90, minlongitude=-180, maxlongitude=180)
            self.assertEqual(usgs.fetch_events(T0, T0, 2.5, bbox), [{"id": "a"}])
        self.assertEqual(get.call_count, 2)

    @mock.patch("time.sleep")
    def test_se_rinde_tras_tres_5xx(self, _):
        with mock.patch("requests.get", return_value=response(503)) as get:
            with self.assertRaises(requests.HTTPError):
                usgs._get("https://example.test")
        self.assertEqual(get.call_count, 3)

    def test_dyfi_calcula_el_centro_de_cada_celda(self):
        detail = response(json={"properties": {"products": {"dyfi": [{"contents": {"dyfi_geo_10km.geojson": {"url": "u"}}}]}}})
        ring = [[10, 20], [12, 20], [12, 22], [10, 22]]
        grid = response(json={"features": [
            {"properties": {"cdi": 3.4, "nresp": 7}, "geometry": {"type": "Polygon", "coordinates": [ring]}},
            {"properties": {}, "geometry": {"type": "Point", "coordinates": [1, 2]}},
        ]})
        with mock.patch("requests.get", side_effect=[detail, grid]):
            self.assertEqual(usgs.fetch_dyfi_points("https://example.test"), [{"lat": 21, "lon": 11, "intensity": 3.4, "responses": 7}])

    def test_dyfi_sin_url(self):
        self.assertEqual(usgs.fetch_dyfi_points(None), [])


class GFZ(unittest.TestCase):
    line = "gfz2026abcd|2026-10-22T12:00:05|-30.1|-71.4|40|||||M|4.8||Coquimbo, Chile"

    def test_lee_el_catalogo(self):
        events = gfz.parse_text_catalog("#EventID|Time\n" + self.line + "\nbasura\n")
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["magnitude"], 4.8)
        self.assertEqual(events[0]["time"], datetime(2026, 10, 22, 12, 0, 5, tzinfo=timezone.utc))

    def test_204_es_sin_resultados(self):
        with mock.patch("requests.get", return_value=response(204)):
            self.assertEqual(gfz.fetch_events(T0, T0, 2.5), [])


class PTWC(unittest.TestCase):
    feed = b"""<feed xmlns="http://www.w3.org/2005/Atom" xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#"><entry>
      <title>NEAR COAST OF CENTRAL CHILE</title><updated>2026-10-22T12:20:00Z</updated>
      <geo:lat>-30.0</geo:lat><geo:long>-71.5</geo:long>
      <link title="Bulletin" href="https://www.tsunami.gov/events/PHEB/2026/10/22/abc123/2/WEPA40/WEPA40.txt"/>
      <summary>Category: Information Bulletin Issue Time: x Preliminary Magnitude: 6.1(Mw)</summary></entry></feed>"""

    def test_lee_el_feed(self):
        [entry] = ptwc.parse_feed(self.feed)
        self.assertEqual((entry["event_key"], entry["number"], entry["magnitude"]), ("PHEB/2026/10/22/abc123", 2, 6.1))

    def test_hora_de_origen(self):
        self.assertEqual(ptwc.parse_origin_time("ORIGIN TIME - 1200 UTC OCT 22 2026"), T0)
        self.assertIsNone(ptwc.parse_origin_time("sin hora"))

    def test_boletin_nuevo_se_descarga_y_el_conocido_no(self):
        text = response(text="ORIGIN TIME - 1200 UTC OCT 22 2026")
        with mock.patch.object(ptwc, "FEED_URLS", ["feed"]), mock.patch("requests.get", side_effect=[response(content=self.feed), text]):
            [b] = ptwc.fetch_new_bulletins({})
        self.assertEqual(b["origin_time"], T0.isoformat())
        with mock.patch.object(ptwc, "FEED_URLS", ["feed"]), mock.patch("requests.get", return_value=response(content=self.feed)) as get:
            self.assertEqual(ptwc.fetch_new_bulletins({"PHEB/2026/10/22/abc123": 2}), [])
        self.assertEqual(get.call_count, 1)

    def test_lee_el_archivo_historico(self):
        cells = ["10-22-2026 12:20:00", "10-22-2026 12:00:07", "6.1", "x", "30.0 S", "71.5 W", "CHILE", "Information"]
        html = "<tr>" + "".join(f"<td>{c}</td>" for c in cells) + '<td><a href="/events/PHEB/2026/10/22/abc123/2/WEPA40/WEPA40.txt">t</a></td></tr>'
        [b] = ptwc.parse_archive(html, datetime(2026, 10, 1, tzinfo=timezone.utc))
        self.assertEqual((b["lat"], b["lon"], b["magnitude"]), (-30.0, -71.5, 6.1))


class CSN(unittest.TestCase):
    def test_portada_distingue_percibidos(self):
        html = '''<table class="sismologia"><tr><th>x</th></tr>
          <tr class="percibido"><td><a href="/sismicidad/1.html">12:00</a><br>20 km al O de Coquimbo</td><td>40 km</td><td>4.6 Ml</td></tr>
          <tr><td><a href="/sismicidad/2.html">11:00</a><br>Ollagüe</td><td>100 km</td><td>3.1</td></tr></table>'''
        with mock.patch("requests.get", return_value=response(text=html)):
            events = csn.fetch_recent_events()
        self.assertEqual([(e["place"], e["felt"], e["magnitude"]) for e in events], [("20 km al O de Coquimbo", True, 4.6), ("Ollagüe", False, 3.1)])

    def test_informe(self):
        rows = {"Referencia": "Coquimbo", "Hora UTC": "12:00:00 22/10/2026", "Latitud": "-29.95", "Longitud": "-71.34", "Profundidad": "40 km", "Magnitud": "4.6 Ml"}
        html = "<table>" + "".join(f"<tr><td>{k}</td><td>{v}</td></tr>" for k, v in rows.items()) + '</table><a class="boton" href="https://senapred.test/a">x</a>'
        with mock.patch("requests.get", return_value=response(text=html)):
            d = csn.fetch_event_detail("https://csn.test/1.html")
        self.assertEqual((d["lat"], d["magnitude"], d["magnitude_type"], d["utc_time"], d["senapred_url"]), (-29.95, 4.6, "Ml", T0, "https://senapred.test/a"))

    def test_texto_de_intensidades(self):
        text = "Región: Coquimbo\nCoquimbo:\nIV\nRí\u00ado Hurtado:\nIII\nFuente:\nSENAPRED"
        self.assertEqual([(e["comuna"], e["intensity"], e["region"]) for e in csn._parse_intensity_text(text)], [("Coquimbo", 4, "Coquimbo"), ("Río Hurtado", 3, "Coquimbo")])

    def test_hora_en_el_link_respeta_horario_de_verano(self):
        summer = csn._senapred_slug_time("https://senapred.cl/evento/sismo-2026-12-16-10-00-00")
        winter = csn._senapred_slug_time("https://senapred.cl/evento/sismo-2026-06-16-10-00-00")
        self.assertEqual(summer.astimezone(timezone.utc).hour, 13)
        self.assertEqual(winter.astimezone(timezone.utc).hour, 14)
        self.assertIsNone(csn._senapred_slug_time("https://senapred.cl/evento/sin-fecha"))

    def test_archivo_de_senapred_con_playwright_simulado(self):
        page = mock.MagicMock()
        page.eval_on_selector_all.return_value = [
            {"text": "Sismo de menor intensidad", "href": "https://senapred.cl/evento/sismo-2026-12-16-10-00-00"},
            {"text": "Incendio forestal", "href": "https://senapred.cl/evento/incendio-2026-12-16-10-00-00"},
            {"text": "Inicio", "href": "https://senapred.cl/"},
        ]
        api = mock.MagicMock()
        api.sync_playwright.return_value.__enter__.return_value.chromium.launch.return_value.new_page.return_value = page
        with mock.patch.dict(sys.modules, {"playwright": types.ModuleType("playwright"), "playwright.sync_api": api}):
            events = csn.fetch_senapred_seismic_events()
        self.assertEqual([e["url"] for e in events], ["https://senapred.cl/evento/sismo-2026-12-16-10-00-00"])


@mock.patch.dict(os.environ, {"BLUESKY_HANDLE": "prueba.test", "BLUESKY_APP_PASSWORD": "valor-de-prueba"})
@mock.patch("builtins.print")
class Bluesky(unittest.TestCase):
    @mock.patch.object(bluesky.keywords, "SEARCH_QUERIES", ["sismo", "temblor"])
    def test_deduplica_por_enlace(self, _):
        posts = {"posts": [{"uri": "at://x/post/abc", "author": {"handle": "ana.test"}, "record": {"text": "tremendo sismo en Chile", "createdAt": "2026-10-22T12:00:00Z"}}]}
        with mock.patch("requests.post", return_value=response(json={"accessJwt": "t"})), mock.patch("requests.get", return_value=response(json=posts)):
            mentions = bluesky.fetch_bluesky_mentions()
        self.assertEqual([m["link"] for m in mentions], ["https://bsky.app/profile/ana.test/post/abc"])

    def test_login_fallido_devuelve_vacio(self, _):
        with mock.patch("requests.post", side_effect=requests.ConnectionError()):
            self.assertEqual(bluesky.fetch_bluesky_mentions(), [])


class Mastodon(unittest.TestCase):
    def status(self, text, acct="ana"):
        return {"content": f"<p>{text}</p>", "url": "https://m.test/1", "account": {"acct": acct}, "created_at": "2026-10-22T12:00:00Z"}

    def test_post_normal(self):
        post = mastodon._parse_status(self.status("Fuerte sismo en Santiago"))
        self.assertEqual(post["author_handle"], "ana@mastodon.social")

    def test_bot_bajo_5_se_descarta(self):
        self.assertIsNone(mastodon._parse_status(self.status("sismo de magnitud 3,2", acct="monitorsismico")))

    def test_bot_sobre_5_pasa(self):
        self.assertIsNotNone(mastodon._parse_status(self.status("sismo de magnitud 5,6", acct="monitorsismico")))


class GoogleNews(unittest.TestCase):
    def test_lee_rss_y_excluye_medios_bloqueados(self):
        rss = '''<rss><channel>
          <item><title>Sismo en Coquimbo</title><link>https://a.test/1</link><pubDate>Thu, 22 Oct 2026 12:00:00 GMT</pubDate><source url="https://www.emol.com">Emol</source></item>
          <item><title>Sismo en Santiago</title><link>https://a.test/2</link><source url="https://www.infobae.com">Infobae</source></item>
        </channel></rss>'''
        with mock.patch("requests.get", return_value=response(text=rss)):
            items = social._fetch_query("sismo Chile")
        self.assertEqual([(i["link"], i["source"], i["published"]) for i in items], [("https://a.test/1", "Emol", "2026-10-22T12:00:00+00:00")])
