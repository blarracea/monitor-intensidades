"""
Salud de las fuentes de datos: cuenta cuantas corridas SEGUIDAS lleva fallando cada una.

Cada fuente avisa con ok(nombre) o fail(nombre, error) durante la corrida, y save() lo vuelca al final en
data/health/sources.json (se commitea con el resto de data/, asi el conteo sobrevive entre corridas). Una fuente
que hace varias consultas (Bluesky por palabra clave, PTWC por feed) solo cuenta como caida si NINGUNA resulto.
backend/alerts.py lee ese archivo y abre un Issue cuando el conteo llega al umbral.
"""
import json

import storage

SOURCES = {"usgs": "USGS", "csn": "CSN", "gfz": "GFZ", "ptwc": "PTWC", "bluesky": "Bluesky", "mastodon": "Mastodon"}

_succeeded = set()
_errors = {}


def state_file():
    return storage.DATA_DIR / "health" / "sources.json"


def reset():
    _succeeded.clear()
    _errors.clear()


def ok(source):
    _succeeded.add(source)


def fail(source, error):
    text = f"{type(error).__name__}: {error}" if isinstance(error, BaseException) else str(error)
    _errors[source] = text[:1500]


def load():
    try:
        return json.loads(state_file().read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return {}


def save():
    """Suma una falla a cada fuente caida y borra el conteo de las que respondieron. Las que no se consultaron quedan igual."""
    before = load()
    after = dict(before)
    for source in _succeeded:
        after.pop(source, None)
    for source, error in _errors.items():
        if source not in _succeeded:
            previous = before.get(source, {}).get("failures", 0)
            after[source] = {"failures": previous + 1, "last_error": error}
    if after != before:
        path = state_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(after, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    reset()
    return after
