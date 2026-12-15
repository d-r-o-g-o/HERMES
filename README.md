# HERMES

Self-hosted, air-gap-capable internal file storage and sharing vault — built exclusively for **internal LAN & VPN subnets**, supporting **multi-GB resumable file transfers**, **zero-copy downloads**, **Team Drives**, **User/Group ACLs**, **Internal Share Links**, and **CLI Personal Access Tokens**.

---

## Deploying HERMES on Another Machine in Your Network

Only **Docker** (with `docker compose`) and **OpenSSL** are required on the target Linux host — no Go, Node.js, or PostgreSQL installation needed on the host.

### 1. Copy the Project to the Target LAN Server

Run from your current machine (excludes local `data/`, `.env`, `certs/`, and `node_modules/` so the target server starts clean):

```bash
tar --exclude='./data' \
    --exclude='./.env' \
    --exclude='./deploy/tls/certs' \
    --exclude='./frontend/node_modules' \
    --exclude='./frontend/dist' \
    -czf /tmp/hermes-deploy.tar.gz .

scp /tmp/hermes-deploy.tar.gz <user>@<TARGET_LAN_IP>:~/
```

### 2. Run One-Command Setup on the Target Server

SSH into `<TARGET_LAN_IP>` and run:

```bash
mkdir -p ~/HERMES && tar -xzf ~/hermes-deploy.tar.gz -C ~/HERMES
cd ~/HERMES
./setup-server.sh
```

`./setup-server.sh` automatically:
1. Detects the server's LAN/VPN IPv4 interfaces and populates `ALLOWED_CIDRS` in `.env` alongside fresh random 256-bit `APP_SECRET_KEY` and `POSTGRES_PASSWORD` secrets.
2. Generates a fresh **HERMES Root CA** (`deploy/tls/certs/hermes-root-ca.crt`) and SAN server TLS certificate matching that server's exact IP and `hermes.internal.lan`.
3. Builds and starts `hermes_db`, `hermes_api`, and `hermes_proxy`.

> **Mounting a NAS or Dedicated Disk:** Before or after setup, edit `HOST_STORAGE_PATH=/mnt/nas/hermes_storage` in `.env` and run `docker compose up -d`. Keep the single storage root on one filesystem so finalizing multi-GB uploads remains an instant atomic `rename()`.

### 3. (Optional) Apply Kernel-Level Host Firewall Lockdown

```bash
./deploy/firewall/apply-lan-lockdown.sh --dry-run
sudo ./deploy/firewall/apply-lan-lockdown.sh --apply
```

---

## Core Architecture Highlights

- **4-Layer Internal Network Isolation:**
  1. Optional host `iptables` chain (`HERMES_LAN_GUARD` on `INPUT` + `DOCKER-USER`).
  2. Nginx edge reverse proxy running in `network_mode: host` (preserving authentic client socket IPs across LAN & WireGuard interfaces without Docker NAT masquerading) with `allow <CIDR>; deny all;`.
  3. Go API `NetworkGuard` middleware with live Admin CIDR tightening.
  4. Built-in Argon2id accounts, `HttpOnly; SameSite=Strict` CSRF-protected `hermes_session` cookies, forced first-login password rotation, and revocable CLI Personal Access Tokens (`hrm_pat_...`).
- **Multi-GB LAN Storage Engine:**
  - **16 MiB Offset-Based Resumable Uploads:** Writes directly to `staging/<session>.part` while persisting a 108-byte incremental SHA-256 hash state, followed by an instant (< 5 ms) atomic `rename()` into 2-level sharded `blobs/xx/yy/<uuid>`.
  - **Zero-Copy Downloads (`X-Accel-Redirect`):** Nginx streams finalized files directly from a **read-only (`:ro`)** blob mount via kernel `sendfile` with native HTTP `Range` pause/resume support.
  - **Binary & Artifact Browser Sandboxing:** Enforces `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment`, and `Content-Security-Policy: default-src 'none'; sandbox`.
