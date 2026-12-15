#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Optional Host Kernel Firewall Helper (iptables)
# Restricts incoming TCP connections on HTTPS_PORT and HTTP_REDIRECT_PORT
# strictly to ALLOWED_CIDRS before packets reach userland / Docker.
#
# Usage:
#   ./apply-lan-lockdown.sh --dry-run
#   sudo ./apply-lan-lockdown.sh --apply
#   sudo ./apply-lan-lockdown.sh --remove
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

if [[ -f "${ROOT_DIR}/.env" ]]; then
  # shellcheck disable=SC1091
  source "${ROOT_DIR}/.env"
elif [[ -f "${ROOT_DIR}/.env.example" ]]; then
  # shellcheck disable=SC1091
  source "${ROOT_DIR}/.env.example"
fi

HTTPS_PORT="${HTTPS_PORT:-8443}"
HTTP_REDIRECT_PORT="${HTTP_REDIRECT_PORT:-8088}"
ALLOWED_CIDRS="${ALLOWED_CIDRS:-127.0.0.0/8,172.16.0.0/23,10.44.44.0/24,10.88.88.0/24,192.168.0.0/16}"
CHAIN_NAME="HERMES_LAN_GUARD"
MODE="${1:---dry-run}"

IFS=',' read -r -a CIDR_ARRAY <<< "${ALLOWED_CIDRS}"

run_ipt() {
  if [[ "${MODE}" == "--dry-run" ]]; then
    echo "iptables $*"
  else
    iptables "$@"
  fi
}

remove_rules() {
  for parent in INPUT DOCKER-USER; do
    if iptables -L "${parent}" -n >/dev/null 2>&1; then
      while iptables -C "${parent}" -p tcp -m multiport --dports "${HTTPS_PORT},${HTTP_REDIRECT_PORT}" -j "${CHAIN_NAME}" 2>/dev/null; do
        run_ipt -D "${parent}" -p tcp -m multiport --dports "${HTTPS_PORT},${HTTP_REDIRECT_PORT}" -j "${CHAIN_NAME}"
      done
    fi
  done
  if iptables -L "${CHAIN_NAME}" -n >/dev/null 2>&1; then
    run_ipt -F "${CHAIN_NAME}"
    run_ipt -X "${CHAIN_NAME}"
  fi
}

case "${MODE}" in
  --dry-run)
    echo "# Dry-run firewall commands for ports ${HTTPS_PORT},${HTTP_REDIRECT_PORT}"
    echo "# Allowed CIDRs: ${ALLOWED_CIDRS}"
    run_ipt -N "${CHAIN_NAME}"
    for cidr in "${CIDR_ARRAY[@]}"; do
      cidr_trimmed="$(echo "${cidr}" | xargs)"
      [[ -n "${cidr_trimmed}" ]] && run_ipt -A "${CHAIN_NAME}" -s "${cidr_trimmed}" -j RETURN
    done
    run_ipt -A "${CHAIN_NAME}" -j DROP
    run_ipt -I INPUT 1 -p tcp -m multiport --dports "${HTTPS_PORT},${HTTP_REDIRECT_PORT}" -j "${CHAIN_NAME}"
    ;;
  --apply)
    remove_rules
    run_ipt -N "${CHAIN_NAME}"
    for cidr in "${CIDR_ARRAY[@]}"; do
      cidr_trimmed="$(echo "${cidr}" | xargs)"
      [[ -n "${cidr_trimmed}" ]] && run_ipt -A "${CHAIN_NAME}" -s "${cidr_trimmed}" -j RETURN
    done
    run_ipt -A "${CHAIN_NAME}" -j DROP
    run_ipt -I INPUT 1 -p tcp -m multiport --dports "${HTTPS_PORT},${HTTP_REDIRECT_PORT}" -j "${CHAIN_NAME}"
    if iptables -L DOCKER-USER -n >/dev/null 2>&1; then
      run_ipt -I DOCKER-USER 1 -p tcp -m multiport --dports "${HTTPS_PORT},${HTTP_REDIRECT_PORT}" -j "${CHAIN_NAME}"
    fi
    echo "[+] Applied ${CHAIN_NAME} firewall lockdown for ports ${HTTPS_PORT},${HTTP_REDIRECT_PORT}."
    ;;
  --remove)
    remove_rules
    echo "[+] Removed ${CHAIN_NAME} firewall rules."
    ;;
  *)
    echo "Usage: $0 [--dry-run | --apply | --remove]" >&2
    exit 1
    ;;
esac
