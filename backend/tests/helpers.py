"""Datos de ejemplo compartidos por las pruebas. Nada de esto toca la red ni data/."""
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

# storage.py fija su carpeta de datos al importarse: se apunta a una temporal para no tocar data/ jamas.
os.environ["SISMOS_DATA_DIR"] = tempfile.mkdtemp(prefix="sismos-tests-")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

T0 = datetime(2026, 10, 22, 12, 0, tzinfo=timezone.utc)
COQUIMBO = (-29.95, -71.34)


def event(minutes=0, magnitude=4.6, lat=COQUIMBO[0], lon=COQUIMBO[1], id="csn:1", place="20 km al O de Coquimbo, Chile", **extra):
    record = {
        "id": id, "source": "csn", "time": (T0 + timedelta(minutes=minutes)).isoformat(),
        "lat": lat, "lon": lon, "magnitude": magnitude, "place": place,
        "dyfi_points": [], "intensity_source": None, "senapred_url": None,
        "csn_informe_url": None, "usgs_url": None, "gfz_url": None, "ptwc_url": None,
    }
    record.update(extra)
    return record


def point(lat=COQUIMBO[0], lon=COQUIMBO[1], intensity=4):
    return {"lat": lat, "lon": lon, "intensity": intensity, "responses": None, "comuna": "Coquimbo", "region": "Coquimbo"}
