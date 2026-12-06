"""PosidoniaGuard · lance TOUTE la plateforme depuis une seule fenêtre (Windows, Linux, macOS).

    python DEMARRER.py                 démarre les 5 services, ouvre le navigateur
    python DEMARRER.py --verifier      vérifie seulement (Python, paquets, Node, ports, agents)
    python DEMARRER.py --agents        réimporte et republie les 7 agents n8n avant de démarrer
    python DEMARRER.py --sans-n8n      sans les agents (les scénarios marchent quand même, en local)

Lancer avec LE python où les paquets sont installés (Anaconda : « Anaconda Prompt », ou
le chemin complet, ex. C:\\Users\\FIRAS\\anaconda3\\python.exe DEMARRER.py).
Tous les services utilisent ce même python : plus de fenêtre qui se ferme avec un message vide.
Chaque service écrit son journal dans logs/<service>.log ; en cas d'échec, les dernières lignes
s'affichent ici. Ctrl+C arrête tout.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

RACINE = Path(__file__).resolve().parent
LOGS = RACINE / "logs"
WINDOWS = os.name == "nt"
PY = sys.executable

VERT, ROUGE, JAUNE, CYAN, FIN = ("\033[32m", "\033[31m", "\033[33m", "\033[36m", "\033[0m")
if WINDOWS:
    os.system("")                                   # active les couleurs ANSI dans la console Windows


def ok(m): print(f"  {VERT}✓{FIN} {m}", flush=True)
def ko(m): print(f"  {ROUGE}✗{FIN} {m}", flush=True)
def info(m): print(f"  {JAUNE}!{FIN} {m}", flush=True)
def titre(m): print(f"\n{CYAN}{m}{FIN}", flush=True)


def outil(nom: str) -> str | None:
    """npx / npm / node : sous Windows ce sont des .cmd, qu'il faut appeler avec leur extension."""
    for n in ([nom + ".cmd", nom + ".exe", nom] if WINDOWS else [nom]):
        p = shutil.which(n)
        if p:
            return p
    return None


def port_ouvert(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def http_ok(url: str, timeout: float = 2) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.status < 500
    except urllib.error.HTTPError as e:
        return e.code < 500
    except Exception:
        return False


def ip_locale() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))            # aucun paquet envoyé : sert à trouver l'interface
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


def fin_journal(fichier: Path, n: int = 25) -> str:
    try:
        lignes = fichier.read_text(encoding="utf-8", errors="replace").splitlines()
    except FileNotFoundError:
        return "     (journal vide)"
    utiles = [l for l in lignes if l.strip()][-n:]
    return "\n".join("     │ " + l for l in utiles) or "     (journal vide)"


# ------------------------------------------------------------------ vérifications
PAQUETS = {  # module → paquet pip
    "fastapi": "fastapi", "uvicorn": "uvicorn", "multipart": "python-multipart", "numpy": "numpy",
    "PIL": "pillow", "cv2": "opencv-python-headless", "httpx": "httpx", "requests": "requests",
    "websockets": "websockets", "pydantic": "pydantic",
}
FACULTATIFS = {"torch": "torch", "transformers": "transformers", "ultralytics": "ultralytics"}


def verifier(args) -> bool:
    bon = True
    titre("1. Python")
    print(f"  {PY}  (Python {sys.version.split()[0]})")
    if sys.version_info < (3, 10):
        ko("Python 3.10 ou plus récent requis"); bon = False
    manquants = [p for m, p in PAQUETS.items() if importlib.util.find_spec(m) is None]
    if manquants:
        ko("paquets manquants : " + ", ".join(manquants))
        print(f'     → "{PY}" -m pip install ' + " ".join(manquants))
        bon = False
    else:
        ok("paquets de l'API et du jumeau présents")
    fac = [p for m, p in FACULTATIFS.items() if importlib.util.find_spec(m) is None]
    if fac:
        info("facultatifs absents (" + ", ".join(fac) + ") : Transformer en mode couleur, YOLO côté téléphone. OK pour la démo.")

    if bon:
        # charge réellement l'API : une erreur d'import ou de .env apparaît ici, en clair
        p = subprocess.run([PY, "-c", "import pg_analyse.api, pg_analyse.agents_api; print('ok')"],
                           cwd=RACINE / "pg-analyse", capture_output=True, text=True)
        if p.returncode == 0:
            ok("l'API d'analyse se charge sans erreur")
        else:
            ko("l'API d'analyse ne se charge pas :")
            print("\n".join("     │ " + l for l in (p.stderr or p.stdout).splitlines()[-15:]))
            bon = False

    titre("2. Node.js (plateforme + n8n)")
    node, npx, npm = outil("node"), outil("npx"), outil("npm")
    if not (node and npx and npm):
        ko("Node.js introuvable dans le PATH → installer Node 24 LTS (nodejs.org) puis rouvrir le terminal")
        bon = False
    else:
        v = subprocess.run([node, "-v"], capture_output=True, text=True).stdout.strip()
        ok(f"Node {v}")
        if not (RACINE / "twin" / "node_modules").exists():
            info("dépendances de la plateforme absentes : installation (npm install, 1 à 3 min)…")
            r = subprocess.run([npm, "install"], cwd=RACINE / "twin")
            (ok if r.returncode == 0 else ko)("npm install " + ("terminé" if r.returncode == 0 else "en échec"))
            bon = bon and r.returncode == 0

    titre("3. Ports")
    for nom, port in SERVICES_PORTS.items():
        if port_ouvert(port):
            info(f"{port} ({nom}) déjà occupé : service déjà lancé ? Il sera réutilisé.")
        else:
            ok(f"{port} libre ({nom})")
    return bon


SERVICES_PORTS = {"API d'analyse": 8100, "Runner P6": 8200, "Jumeau": 8000, "n8n": 5678, "Plateforme": 5173}


# ------------------------------------------------------------------ agents n8n
def empreinte_agents() -> str:
    h = hashlib.sha1()
    for f in sorted((RACINE / "pg-agents" / "n8n" / "workflows").glob("*.json")):
        h.update(f.read_bytes())
    return h.hexdigest()[:12]


def installer_agents(forcer: bool) -> None:
    titre("4. Agents IA (n8n)")
    marque = LOGS / ".agents_installes"
    emp = empreinte_agents()
    if not forcer and marque.exists() and marque.read_text().strip() == emp:
        ok("7 agents déjà importés et publiés (version à jour)")
        return
    if port_ouvert(5678):
        info("n8n tourne déjà : impossible de (re)publier les agents maintenant.")
        print("     → fermer n8n puis relancer : python DEMARRER.py --agents")
        return
    print("  import + publication des 7 agents (1 à 3 min la première fois)…", flush=True)
    r = subprocess.run([PY, str(RACINE / "pg-agents" / "scripts" / "installer_agents.py")])
    if r.returncode == 0:
        marque.write_text(emp)
    else:
        info("publication incomplète : voir les messages ci-dessus (on continue quand même)")


# ------------------------------------------------------------------ lancement
class Service:
    def __init__(self, nom, port, cmd, cwd, sante, delai=60, env=None):
        self.nom, self.port, self.cmd, self.cwd, self.sante, self.delai = nom, port, cmd, cwd, sante, delai
        self.env, self.proc, self.log = env or {}, None, LOGS / f"{nom.lower().replace(' ', '_').replace(chr(39), '')}.log"

    def lancer(self):
        if port_ouvert(self.port):
            info(f"{self.nom} : port {self.port} déjà utilisé → réutilisé")
            return
        env = {**os.environ, "PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8", **self.env}
        fl = subprocess.CREATE_NEW_PROCESS_GROUP if WINDOWS else 0
        self.fh = open(self.log, "w", encoding="utf-8", errors="replace")
        self.proc = subprocess.Popen(self.cmd, cwd=self.cwd, stdout=self.fh, stderr=subprocess.STDOUT, env=env,
                                     creationflags=fl, start_new_session=not WINDOWS)

    def mort(self) -> bool:
        return self.proc is not None and self.proc.poll() is not None

    def arreter(self):
        if self.proc and self.proc.poll() is None:
            if WINDOWS:
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(self.proc.pid)], capture_output=True)
            else:
                try:
                    os.killpg(self.proc.pid, signal.SIGTERM)
                except Exception:
                    self.proc.terminate()


def services(args) -> list[Service]:
    npx, npm = outil("npx"), outil("npm")
    uv = [PY, "-m", "uvicorn"]
    s = [
        Service("API d'analyse", 8100, uv + ["pg_analyse.api:app", "--host", "0.0.0.0", "--port", "8100"],
                RACINE / "pg-analyse", "http://127.0.0.1:8100/sante", 90,
                env={"PG_N8N_URL": os.environ.get("PG_N8N_URL", "http://127.0.0.1:5678/webhook")}),
        Service("Runner P6", 8200, uv + ["pg_experiences.runner:app", "--host", "0.0.0.0", "--port", "8200"],
                RACINE / "pg-analyse", "http://127.0.0.1:8200/docs", 60),
        Service("Jumeau", 8000, uv + ["backend.main:app", "--host", "0.0.0.0", "--port", "8000"],
                RACINE, "http://127.0.0.1:8000/docs", 60),
    ]
    if not args.sans_n8n and npx:
        s.append(Service("n8n", 5678, [npx, "--yes", "n8n", "start"], RACINE / "pg-agents", "http://127.0.0.1:5678/healthz",
                         180, env={"N8N_LISTEN_ADDRESS": "0.0.0.0", "N8N_SECURE_COOKIE": "false",
                                   "N8N_DIAGNOSTICS_ENABLED": "false", "N8N_PERSONALIZATION_ENABLED": "false"}))
    if npm:
        s.append(Service("Plateforme", 5173, [npm, "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173"],
                         RACINE / "twin", "http://127.0.0.1:5173/", 90))
    return s


def main() -> int:
    ap = argparse.ArgumentParser(description="Lance PosidoniaGuard")
    ap.add_argument("--verifier", action="store_true")
    ap.add_argument("--agents", action="store_true")
    ap.add_argument("--sans-n8n", action="store_true")
    ap.add_argument("--sans-navigateur", action="store_true")
    args = ap.parse_args()
    LOGS.mkdir(exist_ok=True)
    print(f"{CYAN}PosidoniaGuard · démarrage{FIN}   ({RACINE})")

    if not verifier(args):
        print(f"\n{ROUGE}Corriger les points ✗ ci-dessus puis relancer.{FIN}")
        return 1
    if not args.sans_n8n and outil("npx"):
        installer_agents(args.agents)
    if args.verifier:
        print(f"\n{VERT}Vérification terminée.{FIN}")
        return 0

    titre("5. Lancement des services (journaux dans logs/)")
    svcs = services(args)
    for s in svcs:
        s.lancer()
    prets, t0 = set(), time.time()
    try:
        while len(prets) < len(svcs):
            for s in svcs:
                if s.nom in prets:
                    continue
                if http_ok(s.sante):
                    prets.add(s.nom); ok(f"{s.nom:<14} http://localhost:{s.port}   ({time.time() - t0:.0f} s)")
                elif s.mort():
                    prets.add(s.nom); ko(f"{s.nom} s'est arrêté. Dernières lignes de {s.log.name} :")
                    print(fin_journal(s.log))
                elif time.time() - t0 > s.delai:
                    prets.add(s.nom); info(f"{s.nom} ne répond pas encore après {s.delai} s (voir logs/{s.log.name})")
            time.sleep(1)

        ip = ip_locale()
        titre("Prêt")
        print(f"  Plateforme   http://localhost:5173        (autre PC / téléphone : http://{ip}:5173)")
        print(f"  API          http://localhost:8100/sante  (application du téléphone : http://{ip}:8100)")
        print(f"  Agents n8n   http://localhost:5678        (webhooks : http://{ip}:5678/webhook/pg-…)")
        print(f"  Jumeau       ws://{ip}:8000/ws")
        if WINDOWS:
            print(f"  {JAUNE}Téléphone : même Wi-Fi que le PC + pare-feu ouvert (une fois, PowerShell administrateur) :{FIN}")
            print('     netsh advfirewall firewall add rule name="PosidoniaGuard" dir=in action=allow protocol=TCP '
                  'localport=8000,8100,5173,5678')
        if not args.sans_navigateur:
            webbrowser.open("http://localhost:5173")
        print(f"\n  Ctrl+C pour tout arrêter.\n")
        signales = set()
        while True:
            time.sleep(2)
            for s in svcs:
                if s.mort() and s.nom not in signales:
                    signales.add(s.nom)
                    ko(f"{s.nom} vient de s'arrêter. Dernières lignes de {s.log.name} :")
                    print(fin_journal(s.log))
    except KeyboardInterrupt:
        print("\nArrêt…")
    finally:
        for s in svcs:
            s.arreter()
    return 0


if __name__ == "__main__":
    sys.exit(main())
