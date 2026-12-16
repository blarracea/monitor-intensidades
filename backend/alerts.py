"""
Abre un Issue en el repositorio cuando una fuente de datos lleva THRESHOLD corridas seguidas fallando (ver health.py).
Si ya hay un Issue abierto para esa fuente no hace nada: no se repite la alerta hasta que el Issue se cierre.
Lo corre collect.yml despues de guardar los datos. Usa el CLI `gh` (en Actions, con GH_TOKEN).
"""
import json
import subprocess

import health

THRESHOLD = 5  # con una corrida cada ~5 min, unos 25 minutos de falla sostenida
LABEL = "fuente-caida"


def marker(source):
    return f"<!-- fuente:{source} -->"


def gh(*args):
    result = subprocess.run(["gh", *args], check=True, capture_output=True, text=True, encoding="utf-8")
    return result.stdout


def issue_body(source, entry):
    error = entry.get("last_error", "").replace("```", "'''")
    name = health.SOURCES.get(source, source)
    return (
        f"{marker(source)}\n"
        f"La fuente **{name}** lleva {entry['failures']} recolecciones seguidas fallando.\n\n"
        f"Último error:\n\n```\n{error}\n```\n\n"
        "Aviso automático de `backend/alerts.py`. No se abrirá otro Issue para esta fuente mientras este siga abierto: "
        "**cierra este Issue cuando el problema esté resuelto** para volver a recibir avisos.\n"
    )


def main():
    down = {s: e for s, e in health.load().items() if e.get("failures", 0) >= THRESHOLD}
    if not down:
        print("Todas las fuentes bajo el umbral de fallas.")
        return
    open_issues = json.loads(gh("issue", "list", "--state", "open", "--label", LABEL, "--limit", "100", "--json", "number,body"))
    for source, entry in down.items():
        existing = next((i["number"] for i in open_issues if marker(source) in (i.get("body") or "")), None)
        if existing:
            print(f"{source}: sigue caida, ya esta avisado en el Issue #{existing}.")
            continue
        gh("label", "create", LABEL, "--force", "--color", "d73a4a", "--description", "Una fuente de datos dejó de responder")
        name = health.SOURCES.get(source, source)
        url = gh("issue", "create", "--label", LABEL, "--title", f"Fuente caída: {name} ({entry['failures']} fallas seguidas)", "--body", issue_body(source, entry))
        print(f"{source}: Issue creado {url.strip()}")


if __name__ == "__main__":
    main()
