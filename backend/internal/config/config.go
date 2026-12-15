package config

import (
	"fmt"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	ListenAddr            string
	DatabaseURL           string
	StorageRoot           string
	AllowedCIDRs          []netip.Prefix
	AllowedCIDRsRaw       string
	UploadChunkSizeBytes  int64
	MaxUploadSizeBytes    int64
	StagingExpiry         time.Duration
	TrashRetentionDays    int
	DefaultUserQuotaBytes int64

	BootstrapAdminUsername   string
	BootstrapAdminEmail      string
	BootstrapAdminPassword   string
	BootstrapForcePassChange bool

	AppSecretKey       string
	SessionTTL         time.Duration
	SecureCookies      bool
	TrustProxyLoopback bool
	TrustedProxyCIDRs  []netip.Prefix
}

func Load() (*Config, error) {
	rawCIDRs := getEnv("ALLOWED_CIDRS", "127.0.0.0/8,172.16.0.0/23,10.44.44.0/24,10.88.88.0/24,192.168.0.0/16")
	prefixes, err := ParseCIDRList(rawCIDRs)
	if err != nil {
		return nil, fmt.Errorf("invalid ALLOWED_CIDRS: %w", err)
	}
	if len(prefixes) == 0 {
		return nil, fmt.Errorf("ALLOWED_CIDRS must contain at least one valid CIDR subnet")
	}

	chunkMB := getEnvInt64("UPLOAD_CHUNK_SIZE_MB", 16)
	if chunkMB < 1 {
		chunkMB = 1
	} else if chunkMB > 128 {
		chunkMB = 128
	}

	maxUploadGB := getEnvInt64("MAX_UPLOAD_SIZE_GB", 50)
	if maxUploadGB < 1 {
		maxUploadGB = 1
	}

	defaultQuotaGB := getEnvInt64("DEFAULT_USER_QUOTA_GB", 50)
	if defaultQuotaGB < 1 {
		defaultQuotaGB = 1
	}

	stagingHours := getEnvInt64("STAGING_EXPIRY_HOURS", 24)
	if stagingHours < 1 {
		stagingHours = 24
	}

	sessionHours := getEnvInt64("SESSION_TTL_HOURS", 24)
	if sessionHours < 1 {
		sessionHours = 24
	}

	trashDays := int(getEnvInt64("TRASH_RETENTION_DAYS", 30))
	if trashDays < 1 {
		trashDays = 30
	}

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		return nil, fmt.Errorf("DATABASE_URL is required")
	}

	trustedRaw := getEnv("TRUSTED_PROXY_CIDRS", "127.0.0.0/8,::1/128,172.30.254.0/29")
	trustedPrefixes, err := ParseCIDRList(trustedRaw)
	if err != nil {
		return nil, fmt.Errorf("invalid TRUSTED_PROXY_CIDRS: %w", err)
	}

	return &Config{
		ListenAddr:            getEnv("LISTEN_ADDR", ":8080"),
		DatabaseURL:           dbURL,
		StorageRoot:           getEnv("STORAGE_ROOT", "./data/storage"),
		AllowedCIDRs:          prefixes,
		AllowedCIDRsRaw:       rawCIDRs,
		UploadChunkSizeBytes:  chunkMB * 1024 * 1024,
		MaxUploadSizeBytes:    maxUploadGB * 1024 * 1024 * 1024,
		StagingExpiry:         time.Duration(stagingHours) * time.Hour,
		TrashRetentionDays:    trashDays,
		DefaultUserQuotaBytes: defaultQuotaGB * 1024 * 1024 * 1024,

		BootstrapAdminUsername:   getEnv("BOOTSTRAP_ADMIN_USERNAME", "admin"),
		BootstrapAdminEmail:      getEnv("BOOTSTRAP_ADMIN_EMAIL", "admin@hermes.lan"),
		BootstrapAdminPassword:   getEnv("BOOTSTRAP_ADMIN_PASSWORD", "ChangeMeOnFirstLogin!2026"),
		BootstrapForcePassChange: getEnvBool("BOOTSTRAP_FORCE_PASSWORD_CHANGE", true),

		AppSecretKey:       getEnv("APP_SECRET_KEY", "hermes_default_dev_secret"),
		SessionTTL:         time.Duration(sessionHours) * time.Hour,
		SecureCookies:      getEnvBool("SECURE_COOKIES", true),
		TrustProxyLoopback: getEnvBool("TRUST_PROXY_LOOPBACK", true),
		TrustedProxyCIDRs:  trustedPrefixes,
	}, nil
}

func ParseCIDRList(raw string) ([]netip.Prefix, error) {
	parts := strings.Split(raw, ",")
	out := make([]netip.Prefix, 0, len(parts))
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed == "" {
			continue
		}
		if !strings.Contains(trimmed, "/") {
			addr, err := netip.ParseAddr(trimmed)
			if err != nil {
				return nil, fmt.Errorf("invalid IP %q: %w", trimmed, err)
			}
			out = append(out, netip.PrefixFrom(addr.Unmap(), addr.Unmap().BitLen()))
			continue
		}
		pfx, err := netip.ParsePrefix(trimmed)
		if err != nil {
			return nil, fmt.Errorf("invalid CIDR %q: %w", trimmed, err)
		}
		out = append(out, pfx.Masked())
	}
	return out, nil
}

func getEnv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func getEnvInt64(key string, fallback int64) int64 {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return fallback
	}
	return n
}

func getEnvBool(key string, fallback bool) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	switch v {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}
