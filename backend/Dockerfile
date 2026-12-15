# syntax=docker/dockerfile:1
# Stage 1: Compile static Go 1.23 binary with BuildKit module & compiler cache
FROM golang:1.23-alpine AS builder
WORKDIR /src

COPY go.mod ./
COPY . .

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go mod tidy && \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/hermes-server ./cmd/server

# Stage 2: Minimal hardened runtime with su-exec privilege drop
FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata wget su-exec && \
    addgroup -S hermes && adduser -S -G hermes hermes

WORKDIR /app
COPY --from=builder /out/hermes-server /app/hermes-server

RUN printf '#!/bin/sh\nset -e\nmkdir -p /data/storage/staging /data/storage/blobs /data/storage/temp_archives\nchmod 0755 /data/storage /data/storage/blobs 2>/dev/null || true\nchown hermes:hermes /data/storage /data/storage/staging /data/storage/blobs /data/storage/temp_archives 2>/dev/null || true\nexec su-exec hermes:hermes /app/hermes-server "$@"\n' > /app/entrypoint.sh && \
    chmod +x /app/entrypoint.sh

EXPOSE 8080
ENTRYPOINT ["/app/entrypoint.sh"]
