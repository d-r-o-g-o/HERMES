#!/bin/sh
set -eu

CERT_DIR="/etc/nginx/certs"
TEMPLATE="/etc/nginx/templates/nginx.conf.template"
OUT_CONF="/etc/nginx/nginx.conf"

INTERNAL_DOMAIN="${INTERNAL_DOMAIN:-hermes.internal.lan}"
HTTPS_PORT="${HTTPS_PORT:-8443}"
HTTP_REDIRECT_PORT="${HTTP_REDIRECT_PORT:-8088}"
API_LOOPBACK_PORT="${API_LOOPBACK_PORT:-18080}"
BIND_IP="${BIND_IP:-}"
ALLOWED_CIDRS="${ALLOWED_CIDRS:-127.0.0.0/8,172.16.0.0/23,10.44.44.0/24,10.88.88.0/24,192.168.0.0/16}"

if [ -n "${BIND_IP}" ]; then
  BIND_PREFIX="${BIND_IP}:"
else
  BIND_PREFIX=""
fi

mkdir -p "${CERT_DIR}"
chmod 755 "${CERT_DIR}" 2>/dev/null || true

# Auto-generate a HERMES internal Root CA + SAN server certificate if not pre-mounted
if [ ! -f "${CERT_DIR}/server.crt" ] || [ ! -f "${CERT_DIR}/server.key" ] || [ ! -f "${CERT_DIR}/hermes-root-ca.crt" ]; then
  echo "[proxy] Generating HERMES internal Root CA and TLS certificate for ${INTERNAL_DOMAIN}..."
  openssl genrsa -out "${CERT_DIR}/hermes-root-ca.key" 4096 2>/dev/null
  openssl req -x509 -new -nodes -key "${CERT_DIR}/hermes-root-ca.key" \
    -sha256 -days 3650 \
    -subj "/C=IN/O=Internal Network/OU=HERMES Root CA/CN=HERMES Root CA" \
    -out "${CERT_DIR}/hermes-root-ca.crt"

  SAN_LIST="DNS:${INTERNAL_DOMAIN},DNS:hermes.lan,DNS:localhost,IP:127.0.0.1"
  if [ -n "${BIND_IP}" ]; then
    SAN_LIST="${SAN_LIST},IP:${BIND_IP}"
  fi

  cat > /tmp/san.cnf <<EOF
authorityKeyIdentifier=keyid,issuer
basicConstraints=CA:FALSE
keyUsage = digitalSignature, nonRepudiation, keyEncipherment, dataEncipherment
extendedKeyUsage = serverAuth
subjectAltName = ${SAN_LIST}
EOF

  openssl genrsa -out "${CERT_DIR}/server.key" 2048 2>/dev/null
  openssl req -new -key "${CERT_DIR}/server.key" \
    -subj "/C=IN/O=Internal Network/OU=HERMES/CN=${INTERNAL_DOMAIN}" \
    -out /tmp/server.csr
  openssl x509 -req -in /tmp/server.csr \
    -CA "${CERT_DIR}/hermes-root-ca.crt" \
    -CAkey "${CERT_DIR}/hermes-root-ca.key" \
    -CAcreateserial -out "${CERT_DIR}/server.crt" \
    -days 825 -sha256 -extfile /tmp/san.cnf 2>/dev/null
  rm -f /tmp/server.csr /tmp/san.cnf
  chmod 600 "${CERT_DIR}/server.key" "${CERT_DIR}/hermes-root-ca.key"
  chmod 644 "${CERT_DIR}/server.crt" "${CERT_DIR}/hermes-root-ca.crt"
fi

CLEAN_CIDRS="$(echo "${ALLOWED_CIDRS}" | tr -d '[:space:]')"
if [ -z "${CLEAN_CIDRS}" ]; then
  echo "[proxy] ERROR: ALLOWED_CIDRS cannot be empty!" >&2
  exit 1
fi

awk \
  -v bind_prefix="${BIND_PREFIX}" \
  -v https_port="${HTTPS_PORT}" \
  -v http_port="${HTTP_REDIRECT_PORT}" \
  -v domain="${INTERNAL_DOMAIN}" \
  -v api_port="${API_LOOPBACK_PORT}" \
  -v cidrs="${CLEAN_CIDRS}" \
  '{
    gsub(/__BIND_PREFIX__/, bind_prefix);
    gsub(/__HTTPS_PORT__/, https_port);
    gsub(/__HTTP_REDIRECT_PORT__/, http_port);
    gsub(/__INTERNAL_DOMAIN__/, domain);
    gsub(/__API_LOOPBACK_PORT__/, api_port);
    if ($0 ~ /__ALLOW_DIRECTIVES__/) {
      n = split(cidrs, arr, ",");
      for (i = 1; i <= n; i++) {
        if (arr[i] != "") {
          printf "        allow %s;\n", arr[i];
        }
      }
      next;
    }
    print;
  }' "${TEMPLATE}" > "${OUT_CONF}"

echo "[proxy] HERMES enforcing internal CIDRs: ${ALLOWED_CIDRS}"
echo "[proxy] Listening on HTTPS ${BIND_PREFIX}${HTTPS_PORT} -> API 127.0.0.1:${API_LOOPBACK_PORT}"

nginx -t
exec nginx -g 'daemon off;'
