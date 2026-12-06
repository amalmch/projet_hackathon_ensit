"""Diagnostic : pourquoi la plateforme dit « API d'analyse injoignable » ?

    cd pg-analyse
    python -m pg_analyse.diagnostic
"""
import importlib
import socket
import sys
import traceback


def port_ouvert(p):
    s = socket.socket()
    s.settimeout(1)
    try:
        return s.connect_ex(("127.0.0.1", p)) == 0
    finally:
        s.close()


print(f"Python {sys.version.split()[0]} · {sys.executable}")
for m in ("fastapi", "uvicorn", "multipart", "numpy", "PIL", "cv2", "torch", "transformers", "ultralytics"):
    try:
        mod = importlib.import_module(m)
        print(f"  ok   {m} {getattr(mod, '__version__', '')}")
    except Exception as e:
        print(f"  MANQUE {m} : {type(e).__name__}: {e}  →  pip install {'python-multipart' if m == 'multipart' else 'opencv-python-headless' if m == 'cv2' else 'pillow' if m == 'PIL' else m}")
print("\nChargement de l'API…")
try:
    from fastapi.testclient import TestClient
    from pg_analyse.api import app
    c = TestClient(app)
    for u in ("/sante", "/zones", "/alertes", "/agents/journal", "/missions", "/missions/active", "/bateaux"):
        r = c.get(u)
        print(f"  {r.status_code}  {u}" + ("" if r.status_code == 200 else f"  ← {r.text[:200]}"))
    print("  L'API se charge correctement.")
except Exception:
    print("  ERREUR au chargement de l'API :")
    traceback.print_exc()
print("\nServices qui tournent :")
for nom, p in (("API d'analyse", 8100), ("Runner P6", 8200), ("Jumeau (Amal)", 8000), ("n8n", 5678), ("Plateforme", 5173)):
    print(f"  {'OUI ' if port_ouvert(p) else 'NON '} {nom} (port {p})")
