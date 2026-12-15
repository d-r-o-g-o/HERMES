#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Generates a dedicated HERMES Internal Root CA and SAN Server Certificate.
# Distribute certs/hermes-root-ca.crt to team browsers/OS trust stores for
# trusted HTTPS without external CA / Let's Encrypt dependencies.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CERT_DIR="${1:-${SCRIPT_DIR}/certs}"
DOMAIN="${INTERNAL_DOMAIN:-hermes.internal.lan}"

mkdir -p "${CERT_DIR}"
chmod 755 "${CERT_DIR}"

CA_KEY="${CERT_DIR}/hermes-root-ca.key"
CA_CRT="${CERT_DIR}/hermes-root-ca.crt"
SRV_KEY="${CERT_DIR}/server.key"
SRV_CSR="${CERT_DIR}/server.csr"
SRV_CRT="${CERT_DIR}/server.crt"
EXT_CFG="${CERT_DIR}/san.cnf"

if [[ ! -f "${CA_KEY}" || ! -f "${CA_CRT}" ]]; then
  echo "[*] Generating HERMES Internal Root CA..."
  openssl genrsa -out "${CA_KEY}" 4096 2>/dev/null
  openssl req -x509 -new -nodes -key "${CA_KEY}" -sha256 -days 3650 \
    -subj "/C=IN/O=Internal Network/OU=HERMES Root CA/CN=HERMES Root CA" \
    -out "${CA_CRT}"
fi

# Collect local non-Docker IPv4 addresses automatically for SAN entries
SAN_ENTRIES="DNS:${DOMAIN},DNS:hermes.lan,DNS:localhost,IP:127.0.0.1"
while read -r iface cidr; do
  ip_only="${cidr%/*}"
  case "${iface}" in
    lo|docker*|br-*|veth*) continue ;;
  esac
  if [[ -n "${ip_only}" ]]; then
    SAN_ENTRIES="${SAN_ENTRIES},IP:${ip_only}"
  fi
done < <(ip -4 -o addr show 2>/dev/null | awk '{print $2, $4}' || true)

cat > "${EXT_CFG}" <<EOF
authorityKeyIdentifier=keyid,issuer
basicConstraints=CA:FALSE
keyUsage = digitalSignature, nonRepudiation, keyEncipherment, dataEncipherment
extendedKeyUsage = serverAuth
subjectAltName = ${SAN_ENTRIES}
EOF

echo "[*] Generating HERMES Server Certificate with SANs: ${SAN_ENTRIES}"
openssl genrsa -out "${SRV_KEY}" 2048 2>/dev/null
openssl req -new -key "${SRV_KEY}" \
  -subj "/C=IN/O=Internal Network/OU=HERMES/CN=${DOMAIN}" \
  -out "${SRV_CSR}"

openssl x509 -req -in "${SRV_CSR}" -CA "${CA_CRT}" -CAkey "${CA_KEY}" \
  -CAcreateserial -out "${SRV_CRT}" -days 825 -sha256 -extfile "${EXT_CFG}" 2>/dev/null

rm -f "${SRV_CSR}" "${EXT_CFG}"
chmod 600 "${CA_KEY}" "${SRV_KEY}"
chmod 644 "${CA_CRT}" "${SRV_CRT}"

echo "[+] HERMES TLS certificates ready in ${CERT_DIR}:"
echo "    Root CA (distribute to clients): ${CA_CRT}"
echo "    Server Cert:                     ${SRV_CRT}"
echo "    Server Key:                      ${SRV_KEY}"
