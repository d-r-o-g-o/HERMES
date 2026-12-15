#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# HERMES — Target Server Setup & Launch Script
# Run this on the internal Linux server where you want to host HERMES.
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${ROOT_DIR}"

echo "========================================================"
echo "  HERMES — Internal Network Storage Vault Setup"
echo "========================================================"

for cmd in docker openssl; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "[!] Required tool '${cmd}' is not installed on this host." >&2
    exit 1
  fi
done

# Auto-detect primary internal LAN IPv4 + CIDR subnet on this host
DETECTED_IPS=()
DETECTED_CIDRS=("127.0.0.0/8")

while read -r iface cidr; do
  case "${iface}" in
    lo|docker*|br-*|veth*) continue ;;
  esac
  ip_addr="${cidr%/*}"
  prefix_len="${cidr#*/}"
  if [[ -n "${ip_addr}" && -n "${prefix_len}" ]]; then
    DETECTED_IPS+=("${ip_addr}")
    # Convert host IP/prefix into network CIDR using python3 if available, else keep standard RFC1918/interface CIDR
    if command -v python3 >/dev/null 2>&1; then
      net_cidr="$(python3 -c "import ipaddress; print(ipaddress.ip_interface('${cidr}').network)" 2>/dev/null || echo "${cidr}")"
    else
      net_cidr="${cidr}"
    fi
    DETECTED_CIDRS+=("${net_cidr}")
  fi
done < <(ip -4 -o addr show 2>/dev/null | awk '{print $2, $4}' || true)

JOINED_CIDRS="$(IFS=','; echo "${DETECTED_CIDRS[*]}")"
PRIMARY_IP="${DETECTED_IPS[0]:-127.0.0.1}"

if [[ ! -f "${ROOT_DIR}/.env" ]]; then
  echo "[*] Creating fresh .env tailored for this server (${PRIMARY_IP})..."
  APP_SECRET="$(openssl rand -hex 32)"
  DB_SECRET="$(openssl rand -hex 20)"

  sed \
    -e "s|^ALLOWED_CIDRS=.*|ALLOWED_CIDRS=${JOINED_CIDRS}|" \
    -e "s|replace_with_64_hex_chars_from_openssl_rand_hex_32|${APP_SECRET}|" \
    -e "s|change_me_hermes_db_secret_2026|${DB_SECRET}|" \
    "${ROOT_DIR}/.env.example" > "${ROOT_DIR}/.env"
  chmod 600 "${ROOT_DIR}/.env"
  echo "[+] Generated .env with auto-detected allowed subnets: ${JOINED_CIDRS}"
else
  echo "[*] Existing .env found — keeping your current settings."
fi

# Source .env for port & storage path values
# shellcheck disable=SC1091
source "${ROOT_DIR}/.env"

STORAGE_DIR="${HOST_STORAGE_PATH:-./data/storage}"
PG_DIR="${HOST_PGDATA_PATH:-./data/postgres}"
mkdir -p "${STORAGE_DIR}/blobs" "${STORAGE_DIR}/staging" "${STORAGE_DIR}/temp_archives" "${PG_DIR}"

echo "[*] Generating HERMES Root CA and SAN TLS certificate for this host..."
INTERNAL_DOMAIN="${INTERNAL_DOMAIN:-hermes.internal.lan}" "${ROOT_DIR}/deploy/tls/generate-internal-ca.sh"

echo "[*] Building and starting HERMES containers (hermes_db, hermes_api, hermes_proxy)..."
docker compose up -d --build

PORT="${HTTPS_PORT:-8443}"
echo ""
echo "========================================================"
echo "  HERMES is LIVE on your internal network!"
echo "========================================================"
echo "  URL (by IP):       https://${PRIMARY_IP}:${PORT}"
echo "  URL (by Domain):   https://${INTERNAL_DOMAIN:-hermes.internal.lan}:${PORT}"
echo "  Allowed Subnets:   ${ALLOWED_CIDRS}"
echo "  Root CA Cert:      https://${PRIMARY_IP}:${PORT}/ca.crt"
echo "  Bootstrap Login:   ${BOOTSTRAP_ADMIN_USERNAME:-admin} / ${BOOTSTRAP_ADMIN_PASSWORD:-ChangeMeOnFirstLogin!2026}"
echo "========================================================"
