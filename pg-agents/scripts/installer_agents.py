"""PosidoniaGuard · importe ET publie les 7 agents dans n8n (1.x ou 2.x, Windows / Linux / macOS).

    n8n doit être ARRÊTÉ (Ctrl+C dans sa fenêtre), puis :
        python scripts/installer_agents.py
    puis relancer n8n (ou python DEMARRER.py, qui appelle ce script tout seul quand il le faut).

Pourquoi : à partir de n8n 2.x un workflow importé reste « brouillon » : ses webhooks ne sont pas
enregistrés (« The requested webhook POST pg-mission is not registered ») tant qu'il n'est pas PUBLIÉ.
`update:workflow --active=true` ne suffit plus ; il faut `publish:workflow --id=...`, un par un.
Les workflows ont des identifiants fixes (pgAgent01Memoire…) : réimporter remplace, sans doublon.
Les anciens doublons « PG · Agent … » (import précédent sans identifiant) sont dépubliés.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

ICI = Path(__file__).resolve().parent
WF_DIR = ICI.parent / "n8n" / "workflows"
WINDOWS = os.name == "nt"


def commande_n8n() -> list[str]:
    if os.environ.get("N8N_CMD"):
        return shlex.split(os.environ["N8N_CMD"], posix=not WINDOWS)
    return ["npx.cmd" if WINDOWS else "npx", "--yes", "n8n"]


def n8n(*args: str, montrer: bool = True) -> tuple[int, str]:
    cmd = commande_n8n() + list(args)
    if montrer:
        print("  >", " ".join(args), flush=True)
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    sortie = (p.stdout or "") + (p.stderr or "")
    return p.returncode, sortie


def lignes_utiles(sortie: str, n: int = 6) -> str:
    l = [x for x in sortie.splitlines() if x.strip() and not x.strip().startswith("at ")]
    return "\n".join("     " + x for x in l[-n:])


def lister() -> dict[str, str]:
    code, out = n8n("list:workflow", montrer=False)
    wf = {}
    for ligne in out.splitlines():
        m = re.match(r"^([A-Za-z0-9_-]{6,40})\|(.+)$", ligne.strip())
        if m:
            wf[m.group(1)] = m.group(2)
    return wf


def lister_actifs() -> set[str]:
    code, out = n8n("list:workflow", "--active=true", "--onlyId", montrer=False)
    return {l.strip() for l in out.splitlines() if re.fullmatch(r"[A-Za-z0-9_-]{6,40}", l.strip())}


def main() -> int:
    fichiers = sorted(WF_DIR.glob("*.json"))
    nos_ids = {json.loads(f.read_text(encoding="utf-8"))["id"]: f.name for f in fichiers}
    print(f"PosidoniaGuard · installation de {len(fichiers)} agents n8n depuis {WF_DIR}")

    code, out = n8n("--version", montrer=False)
    m = re.search(r"(\d+)\.(\d+)\.(\d+)", out)
    if code != 0 or not m:
        print("  ✗ n8n introuvable. Installer Node.js (≥ 20, ≥ 24 pour n8n 2.x) puis réessayer.")
        print(lignes_utiles(out))
        return 1
    majeur = int(m.group(1))
    print(f"  n8n {m.group(0)} détecté")

    code, out = n8n("import:workflow", "--separate", f"--input={WF_DIR}")
    if code != 0:
        print("  ✗ import impossible (n8n tourne encore ? l'arrêter avec Ctrl+C) :")
        print(lignes_utiles(out))
        return 1
    print("  ✓ 7 workflows importés")

    tous = lister()
    actifs = lister_actifs()
    doublons = [i for i, nom in tous.items() if nom.startswith("PG ·") and i not in nos_ids]
    a_couper = [i for i in doublons if i in actifs]
    a_couper += [i for i in nos_ids if i in actifs]          # republier proprement
    for i in a_couper:
        if majeur >= 2:
            n8n("unpublish:workflow", f"--id={i}")
        else:
            n8n("update:workflow", f"--id={i}", "--active=false")
    if doublons:
        print(f"  ✓ {len(doublons)} ancien(s) doublon(s) « PG · Agent » laissé(s) inactif(s) "
              "(on peut les supprimer à la main dans n8n)")

    echecs = []
    for i, f in nos_ids.items():
        if majeur >= 2:
            code, out = n8n("publish:workflow", f"--id={i}")
        else:
            code, out = n8n("update:workflow", f"--id={i}", "--active=true")
        if code != 0:
            echecs.append((f, out))
    if echecs:
        print("  ✗ publication refusée pour :")
        for f, out in echecs:
            print("   -", f)
            print(lignes_utiles(out, 4))
        print("  → ouvrir http://localhost:5678, ouvrir chaque « PG · Agent … » et cliquer « Publish ».")
        return 1

    actifs = lister_actifs()
    ok = [i for i in nos_ids if i in actifs]
    print(f"  ✓ {len(ok)}/{len(nos_ids)} agents publiés (actifs)")
    if len(ok) < len(nos_ids):
        print("  ! certains agents ne sont pas publiés : les publier à la main dans http://localhost:5678")
        return 1
    print("Terminé. Démarrer (ou redémarrer) n8n pour que les webhooks /webhook/pg-… soient enregistrés.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
