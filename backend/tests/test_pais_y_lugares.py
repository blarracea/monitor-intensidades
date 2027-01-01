"""30-12-2026: un sismo referido a San Antonio de los Cobres (Argentina) salia como "..., Chile" y sus noticias
quedaban marcadas como del puerto de San Antonio."""
import unittest

from . import helpers  # noqa: F401  (apunta los datos a una carpeta temporal)

import collect
import comuna_coords


class PaisDeLaReferenciaDelCSN(unittest.TestCase):
    def test_localidades_extranjeras(self):
        for locality, country in (("San Antonio de los Cobres", "Argentina"), ("Tacna", "Perú"), ("Uyuni", "Bolivia")):
            self.assertEqual(collect.with_country(f"61 km al O de {locality}"), f"61 km al O de {locality}, {country}")

    def test_localidades_chilenas(self):
        for locality in ("San Antonio", "Los Andes", "Socaire", "Pichilemu"):
            self.assertEqual(collect.with_country(f"20 km al S de {locality}"), f"20 km al S de {locality}, Chile")

    def test_no_repite_chile(self):
        self.assertEqual(collect.with_country("Costa de Chile"), "Costa de Chile")


class LugaresParecidos(unittest.TestCase):
    def test_nombres_extranjeros_no_marcan_el_chileno(self):
        for text in ("Temblor en San Antonio de los Cobres", "Sismo en San Martín de los Andes", "Temblor en Santiago del Estero"):
            self.assertEqual(comuna_coords.find_known_place(text), (None, None), text)

    def test_los_chilenos_se_siguen_marcando(self):
        self.assertEqual(comuna_coords.find_known_place("Temblor en San Antonio")[0], "san antonio")
        self.assertEqual(comuna_coords.find_known_place("San Antonio de los Cobres y Calama")[0], "calama")
