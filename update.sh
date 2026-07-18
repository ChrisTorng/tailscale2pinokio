#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

if ! git -C "${ROOT_DIR}" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  printf 'update.sh must run from a Git checkout.\n' >&2
  exit 1
fi
if [[ -n "$(git -C "${ROOT_DIR}" status --porcelain)" ]]; then
  printf 'Refusing to update a checkout with uncommitted changes.\n' >&2
  exit 1
fi

git -C "${ROOT_DIR}" pull --ff-only
"${ROOT_DIR}/install.sh"
