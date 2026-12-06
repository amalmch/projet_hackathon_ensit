"""Données d'environnement : température de surface de la mer (Open-Meteo Marine, gratuit, sans clé)."""
from __future__ import annotations

import json
import urllib.request

URL = ("https://marine-api.open-meteo.com/v1/marine?latitude={lat}&longitude={lon}"
       "&current=sea_surface_temperature&timezone=auto")


def sea_surface_temperature(lat: float, lon: float, timeout: float = 4.0) -> float | None:
    """Température de surface (°C) au point donné, ou None si le service est injoignable."""
    try:
        with urllib.request.urlopen(URL.format(lat=lat, lon=lon), timeout=timeout) as r:
            data = json.load(r)
        return float(data["current"]["sea_surface_temperature"])
    except Exception:
        return None
