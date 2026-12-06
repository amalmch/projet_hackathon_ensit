#!/usr/bin/env bash
# PosidoniaGuard · importe ET publie les 7 agents dans n8n (1.x et 2.x). Arrêter n8n avant.
exec python3 "$(dirname "$0")/installer_agents.py"
