# Stage 1: Build Frontend SPA (or use fallback shell before Stage 5 UI is built)
FROM node:20-alpine AS ui-builder
WORKDIR /ui
COPY frontend/ /ui/
RUN if [ -f package.json ]; then \
      npm ci --no-audit --no-fund && npm run build; \
    else \
      mkdir -p dist && printf '<!doctype html><html><head><meta charset="utf-8"><title>HERMES</title></head><body><h1>HERMES Edge Online</h1></body></html>' > dist/index.html; \
    fi

# Stage 2: Nginx Edge Reverse Proxy with OpenSSL & CIDR Guard
FROM nginx:1.27-alpine
RUN apk add --no-cache openssl

COPY deploy/nginx/nginx.conf.template /etc/nginx/templates/nginx.conf.template
COPY deploy/nginx/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

COPY --from=ui-builder /ui/dist /usr/share/nginx/html

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
