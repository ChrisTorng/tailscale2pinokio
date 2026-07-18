#!/usr/bin/env bash
set -euo pipefail

DATA_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-${HOME}/.config}"
INSTALL_DIR="${DATA_HOME}/tailscale2pinokio"
CONFIG_DIR="${CONFIG_HOME}/tailscale2pinokio"
SERVICE_FILE="${CONFIG_HOME}/systemd/user/tailscale2pinokio.service"

systemctl --user disable --now tailscale2pinokio.service 2>/dev/null || true

if [[ -f "${INSTALL_DIR}/server.js" && -f "${CONFIG_DIR}/.env" ]]; then
  ENV_FILE="${CONFIG_DIR}/.env" node "${INSTALL_DIR}/server.js" cleanup || \
    printf 'Warning: unable to remove one or more Tailscale Serve entries.\n' >&2
fi

rm -f "${SERVICE_FILE}"
rm -rf "${INSTALL_DIR}"
systemctl --user daemon-reload

printf 'Uninstalled tailscale2pinokio. Configuration remains in %s.\n' "${CONFIG_DIR}"
printf 'Remove that directory manually if it is no longer needed.\n'
