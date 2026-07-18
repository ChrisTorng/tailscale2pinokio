#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_ENV="${ENV_FILE:-${ROOT_DIR}/.env}"
DATA_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-${HOME}/.config}"
INSTALL_DIR="${DATA_HOME}/tailscale2pinokio"
CONFIG_DIR="${CONFIG_HOME}/tailscale2pinokio"
SYSTEMD_DIR="${CONFIG_HOME}/systemd/user"
SERVICE_FILE="${SYSTEMD_DIR}/tailscale2pinokio.service"

if [[ "${INSTALL_DIR}${CONFIG_DIR}" == *" "* ]]; then
  printf 'XDG data and config paths containing spaces are not supported.\n' >&2
  exit 1
fi

if [[ ! -f "${SOURCE_ENV}" ]]; then
  printf 'Missing %s\nCopy .env.sample to .env and set TAILSCALE_HOSTNAME first.\n' "${SOURCE_ENV}" >&2
  exit 1
fi

CONFIGURED_HOSTNAME="$(sed -n 's/^TAILSCALE_HOSTNAME=//p' "${SOURCE_ENV}" | tail -n 1)"
if [[ -z "${CONFIGURED_HOSTNAME}" || "${CONFIGURED_HOSTNAME}" == "your-device.your-tailnet.ts.net" ]]; then
  printf 'Set TAILSCALE_HOSTNAME in %s before installing.\n' "${SOURCE_ENV}" >&2
  exit 1
fi

NODE_BIN="$(command -v node || true)"
TAILSCALE_BIN="$(command -v tailscale || true)"
if [[ -z "${NODE_BIN}" ]]; then
  printf 'Node.js 20 or newer is required.\n' >&2
  exit 1
fi
if [[ -z "${TAILSCALE_BIN}" ]]; then
  printf 'Tailscale is required and must be available on PATH.\n' >&2
  exit 1
fi
if ! command -v systemctl >/dev/null 2>&1; then
  printf 'systemd user services are required by install.sh.\n' >&2
  exit 1
fi

NODE_MAJOR="$(${NODE_BIN} -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR < 20 )); then
  printf 'Node.js 20 or newer is required; found %s.\n' "$(${NODE_BIN} --version)" >&2
  exit 1
fi

mkdir -p "${INSTALL_DIR}" "${CONFIG_DIR}" "${SYSTEMD_DIR}"
install -m 0644 "${ROOT_DIR}/server.js" "${INSTALL_DIR}/server.js"
install -m 0644 "${ROOT_DIR}/README.md" "${INSTALL_DIR}/README.md"
install -m 0644 "${ROOT_DIR}/LICENSE" "${INSTALL_DIR}/LICENSE"
install -m 0600 "${SOURCE_ENV}" "${CONFIG_DIR}/.env"

if grep -q '^TAILSCALE_BIN=tailscale$' "${CONFIG_DIR}/.env"; then
  sed -i "s|^TAILSCALE_BIN=tailscale$|TAILSCALE_BIN=${TAILSCALE_BIN}|" "${CONFIG_DIR}/.env"
elif ! grep -q '^TAILSCALE_BIN=' "${CONFIG_DIR}/.env"; then
  printf '\nTAILSCALE_BIN=%s\n' "${TAILSCALE_BIN}" >> "${CONFIG_DIR}/.env"
fi

sed \
  -e "s|@NODE_BIN@|${NODE_BIN}|g" \
  -e "s|@INSTALL_DIR@|${INSTALL_DIR}|g" \
  -e "s|@ENV_FILE@|${CONFIG_DIR}/.env|g" \
  "${ROOT_DIR}/systemd/tailscale2pinokio.service.in" > "${SERVICE_FILE}"
chmod 0644 "${SERVICE_FILE}"

systemd-analyze --user verify "${SERVICE_FILE}"
systemctl --user daemon-reload
systemctl --user enable --now tailscale2pinokio.service
if ! systemctl --user is-active --quiet tailscale2pinokio.service; then
  systemctl --user status tailscale2pinokio.service --no-pager || true
  exit 1
fi

printf 'Installed tailscale2pinokio.\n'
printf 'Status: systemctl --user status tailscale2pinokio.service\n'
