#!/usr/bin/env bash
# PosidoniaGuard · importe et active les 7 agents dans n8n (Linux / macOS). Arrêter n8n avant.
set -u
WF="$(cd "$(dirname "$0")/../n8n/workflows" && pwd)"
npx --yes n8n import:workflow --separate --input="$WF"
npx --yes n8n update:workflow --all --active=true || \
  echo "Activer chaque workflow « PG · Agent … » dans l'interface (bouton Publish / Active)."
echo "Terminé. Relancer : npx n8n start"
