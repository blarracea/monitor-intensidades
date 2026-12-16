"""
Fuente Bluesky -- feed en vivo de posts publicos que mencionan las palabras
clave del proyecto (ver keywords.py), en cualquier parte del mundo -- sin
filtro geografico, a pedido del usuario.

Bluesky exige sesion iniciada para buscar posts (app.bsky.feed.searchPosts):
se verifico que ni siquiera el sitio oficial bsky.app permite buscar estando
deslogueado ("La busqueda no esta disponible actualmente cuando has cerrado
sesion"). Por eso este modulo inicia sesion en cada corrida con una cuenta de
Bluesky y una "contrasena de aplicacion" (token separado y revocable que se
genera en Configuracion > Contrasenas de aplicacion -- nunca la contrasena
real de la cuenta), leidos desde las variables de entorno BLUESKY_HANDLE y
BLUESKY_APP_PASSWORD (secrets de GitHub Actions, ver
.github/workflows/collect.yml). Si no estan configuradas, esta fuente se
salta sin romper el resto de la recoleccion.

El login se hace contra bsky.social (el PDS por defecto, donde vive la
mayoria de las cuentas). La busqueda en si NO se hace contra el AppView
publico (public.api.bsky.app) directamente -- ese dominio esta detras de un
borde/WAF que devuelve 403 para app.bsky.feed.searchPosts incluso con un
token valido (se probo). En cambio se consulta contra el propio PDS
(bsky.social) con el header atproto-proxy, que es el mecanismo estandar de
AT Protocol para que el PDS reenvie internamente la consulta al AppView real
-- ese camino interno no pasa por el borde publico que bloquea la busqueda
directa.
"""
import os
import re
from datetime import datetime, timezone

import requests

import comuna_coords
import health
import keywords

LOGIN_URL = "https://bsky.social/xrpc/com.atproto.server.createSession"
SEARCH_URL = "https://bsky.social/xrpc/app.bsky.feed.searchPosts"
# Le dice al PDS que reenvie esta lexica (que el no implementa) al AppView
# oficial de Bluesky -- mecanismo estandar de AT Protocol para "service proxying".
APPVIEW_PROXY = "did:web:api.bsky.app#bsky_appview"
REQUEST_TIMEOUT = 20
POSTS_PER_KEYWORD = 25

# Los bots de monitoreo republican TODO sismo detectado, la mayoria M2-M4
# que nadie sintio -- se dejan pasar solo si es de una magnitud que si
# amerita aparecer igual que una reaccion organica (mismo umbral que
# collect.RELEVANT_MAGNITUDE para "sismo relevante" en el resto del sitio).
MIN_BOT_MAGNITUDE = 5.0
# Patron del formato que usa toda esta familia de bots: "... #sismo M5.1 | ...".
BOT_MAGNITUDE_PATTERN = re.compile(r"\bM(\d+(?:\.\d+)?)\b")

# Cuentas puntuales excluidas a pedido del usuario -- no encajan en el
# filtro de bot por contenido (_is_automated_alert), asi que se bloquean
# por handle directamente.
BLOCKED_HANDLES = {"ctmtatemblando.bsky.social"}


def fetch_bluesky_mentions():
    """Una busqueda por cada palabra clave, dedupeadas por link al post."""
    handle = os.environ.get("BLUESKY_HANDLE")
    app_password = os.environ.get("BLUESKY_APP_PASSWORD")
    if not handle or not app_password:
        print("Aviso: BLUESKY_HANDLE/BLUESKY_APP_PASSWORD no configurados, se omite Bluesky.")
        return []

    access_jwt = _login(handle, app_password)
    if not access_jwt:
        return []

    mentions = {}
    for keyword in keywords.SEARCH_QUERIES:
        try:
            posts = _search_posts(keyword, access_jwt)
        except requests.HTTPError as exc:
            detail = exc.response.text[:300] if exc.response is not None else str(exc)
            health.fail("bluesky", detail)
            print(f"Aviso: no se pudo consultar Bluesky para '{keyword}' ({detail}).")
            continue
        except Exception as exc:
            health.fail("bluesky", exc)
            print(f"Aviso: no se pudo consultar Bluesky para '{keyword}' ({exc}).")
            continue
        health.ok("bluesky")
        for post in posts:
            mentions[post["link"]] = post
    return list(mentions.values())


def _login(handle, app_password):
    try:
        response = requests.post(
            LOGIN_URL,
            json={"identifier": handle, "password": app_password},
            timeout=REQUEST_TIMEOUT,
        )
        response.raise_for_status()
        return response.json()["accessJwt"]
    except requests.HTTPError as exc:
        # El cuerpo de la respuesta de AT Protocol trae el motivo real (ej.
        # "Invalid identifier or password") sin exponer la credencial en si.
        detail = exc.response.text[:300] if exc.response is not None else str(exc)
        health.fail("bluesky", detail)
        print(f"Aviso: no se pudo iniciar sesion en Bluesky ({detail}).")
        return None
    except Exception as exc:
        health.fail("bluesky", exc)
        print(f"Aviso: no se pudo iniciar sesion en Bluesky ({exc}).")
        return None


def _search_posts(keyword, access_jwt):
    return _search_page(keyword, access_jwt)[0]


def search_window(keyword, access_jwt, since, until, max_pages=3):
    """Busqueda por rango de fechas (since/until, datetime con zona) -- para
    recuperar publicaciones de un sismo pasado (ver backfill.py). Pagina con
    el cursor de Bluesky hasta max_pages de 100."""
    items, cursor = [], None
    for _ in range(max_pages):
        page, cursor = _search_page(keyword, access_jwt, since=since, until=until, limit=100, cursor=cursor)
        items.extend(page)
        if not cursor:
            break
    return items


def _search_page(keyword, access_jwt, since=None, until=None, limit=POSTS_PER_KEYWORD, cursor=None):
    # "terremoto"/"tsunami"/"maremoto" tambien son palabras en otros idiomas
    # (italiano, portugues, ingles) -- se restringe a espanol para no traer
    # ruido de esos idiomas (ya no hay ninguna palabra clave en ingles).
    params = {"q": keyword, "lang": "es", "sort": "latest", "limit": limit}
    if since:
        params["since"] = since.strftime("%Y-%m-%dT%H:%M:%SZ")
    if until:
        params["until"] = until.strftime("%Y-%m-%dT%H:%M:%SZ")
    if cursor:
        params["cursor"] = cursor
    headers = {"Authorization": f"Bearer {access_jwt}", "atproto-proxy": APPVIEW_PROXY}
    response = requests.get(SEARCH_URL, params=params, headers=headers, timeout=REQUEST_TIMEOUT)
    response.raise_for_status()
    data = response.json()

    items = []
    for post in data.get("posts", []):
        text = ((post.get("record") or {}).get("text") or "").strip()
        author = post.get("author") or {}
        handle = author.get("handle")

        if handle and handle.lower() in BLOCKED_HANDLES:
            continue
        if not text or not keywords.is_relevant(text):
            continue
        if _is_automated_alert(text) and not _meets_bot_magnitude_threshold(text):
            continue

        rkey = (post.get("uri") or "").rsplit("/", 1)[-1]
        if not handle or not rkey:
            continue

        place, coords = comuna_coords.find_known_place(text)

        items.append(
            {
                "platform": "bluesky",
                "link": f"https://bsky.app/profile/{handle}/post/{rkey}",
                "text": text,
                "author_handle": handle,
                "author_name": author.get("displayName") or handle,
                "author_avatar": author.get("avatar"),
                "published": _parse_created_at((post.get("record") or {}).get("createdAt")),
                "like_count": post.get("likeCount") or 0,
                "keywords_matched": keywords.matched_keywords(text),
                "place": place,
                "lat": coords[0] if coords else None,
                "lon": coords[1] if coords else None,
            }
        )
    return items, data.get("cursor")


def _is_automated_alert(text):
    """
    El objetivo del panel es gente reaccionando en el momento a un sismo, no
    reposts automaticos de un bot de monitoreo (chile-sismos.bsky.social,
    peru.sismos.live, south-america.bsky.social, etc.) -- esos datos ya
    estan en el mapa/tabla via CSN/SENAPRED, y como estos bots republican
    CUALQUIER sismo detectado (incluso M2.x que nadie sintio), terminan
    inundando el panel y tapando las reacciones reales. Se detectan por el
    llamado a la accion estandarizado que toda esta familia de bots agrega
    a cada post -- mas confiable que una lista de handles conocidos, porque
    tambien atrapa variantes regionales nuevas (ej. "brasil.sismos.live")
    sin tener que agregarlas a mano.
    """
    normalized = keywords.normalize(text)
    return "lo sentiste" in normalized and "envia un informe" in normalized


def _meets_bot_magnitude_threshold(text):
    """Deja pasar el repost de un bot solo si es de un sismo M5.0+ -- lo
    suficientemente grande como para que igual valga la pena verlo, en vez
    de cortar todos los posts de bot sin distincion."""
    match = BOT_MAGNITUDE_PATTERN.search(text)
    if not match:
        return False
    try:
        magnitude = float(match.group(1))
    except ValueError:
        return False
    return magnitude >= MIN_BOT_MAGNITUDE


def _parse_created_at(created_at):
    if not created_at:
        return None
    try:
        parsed = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.astimezone(timezone.utc).isoformat()
