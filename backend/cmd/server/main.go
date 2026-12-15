package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"

	"hermes/backend/internal/access"
	"hermes/backend/internal/admin"
	"hermes/backend/internal/audit"
	"hermes/backend/internal/auth"
	"hermes/backend/internal/config"
	"hermes/backend/internal/db"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/reports"
	"hermes/backend/internal/shares"
	"hermes/backend/internal/storage"
	"hermes/backend/internal/vfs"
)

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	cfg, err := config.Load()
	if err != nil {
		slog.Error("failed to load configuration", "err", err)
		os.Exit(1)
	}

	storageEngine, err := storage.NewEngine(cfg.StorageRoot)
	if err != nil {
		slog.Error("failed to initialize storage engine", "err", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := db.ConnectAndMigrate(ctx, cfg)
	if err != nil {
		slog.Error("failed to connect or migrate database", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	gc := storage.NewGarbageCollector(pool, storageEngine, cfg)
	gc.StartBackgroundLoop(ctx, 15*time.Minute)

	auditor := audit.NewLogger(pool)
	integrity := storage.NewIntegrityChecker(pool, storageEngine, auditor)
	integrity.Start(ctx)
	netGuard := middleware.NewNetworkGuard(cfg.AllowedCIDRs, cfg.TrustProxyLoopback, cfg.TrustedProxyCIDRs, auditor)
	if rt, err := db.LoadRuntimeSettings(ctx, pool, cfg); err == nil && rt.AllowedCIDRs != "" {
		if err := netGuard.UpdateDynamicCIDRs(rt.AllowedCIDRs); err != nil {
			slog.Warn("stored dynamic CIDRs outside baseline ceiling; reverting to baseline", "err", err)
		}
	}

	resolver := access.NewResolver(pool)
	authn := middleware.NewAuthenticator(pool)
	authSvc := auth.NewService(pool, cfg, auditor)
	adminSvc := admin.NewService(pool, cfg, netGuard, gc, integrity, auditor)
	vfsSvc := vfs.NewService(pool, cfg, storageEngine, gc, resolver, auditor)
	sharesSvc := shares.NewService(pool, cfg, storageEngine, gc, resolver, vfsSvc, auditor)
	reportsSvc := reports.NewService(pool, resolver, auditor)

	r := chi.NewRouter()
	r.Use(chimw.Recoverer)
	r.Use(chimw.RequestID)
	r.Use(netGuard.Handler)

	r.Route("/api/v1", func(api chi.Router) {
		api.Get("/healthz", func(w http.ResponseWriter, r *http.Request) {
			if err := pool.Ping(r.Context()); err != nil {
				httputil.WriteError(w, http.StatusServiceUnavailable, "DB_UNHEALTHY", "Database unreachable")
				return
			}
			httputil.WriteJSON(w, http.StatusOK, map[string]any{
				"status":    "ok",
				"client_ip": middleware.ClientIP(r.Context()),
			})
		})

		// Public-within-LAN Authentication Entrypoint
		api.Post("/auth/login", authSvc.HandleLogin)

		// Public-within-LAN Shareable Links (still strictly inside CIDR guard, with optional auth)
		api.Group(func(lanPublic chi.Router) {
			lanPublic.Use(authn.OptionalAuth)
			lanPublic.Mount("/public/links", sharesSvc.PublicInternalLinkRoutes())
		})

		// Authenticated Internal User & Admin Routes
		api.Group(func(protected chi.Router) {
			protected.Use(authn.RequireAuth)

			protected.Post("/auth/logout", authSvc.HandleLogout)
			protected.Get("/auth/me", authSvc.HandleMe)
			protected.Post("/auth/change-password", authSvc.HandleChangePassword)
			protected.Patch("/auth/profile", authSvc.HandleUpdateProfile)
			protected.Post("/auth/avatar", authSvc.HandleUploadAvatar)
			protected.Delete("/auth/avatar", authSvc.HandleDeleteAvatar)
			protected.Get("/users/{id}/avatar", authSvc.HandleGetAvatar)

			protected.Get("/auth/tokens", authSvc.HandleListTokens)
			protected.Post("/auth/tokens", authSvc.HandleCreateToken)
			protected.Delete("/auth/tokens/{id}", authSvc.HandleRevokeToken)

			protected.Get("/auth/sessions", authSvc.HandleListSessions)
			protected.Delete("/auth/sessions/{id}", authSvc.HandleRevokeSession)

			protected.Get("/directory/targets", authSvc.HandleDirectoryTargets)

			// Stage 3: Resumable Multi-GB Storage & Virtual Filesystem Routes
			protected.Mount("/uploads", vfsSvc.UploadRoutes())
			protected.Mount("/vfs", vfsSvc.VFSRoutes())
			protected.Mount("/files", vfsSvc.FileRoutes())

			// Stage 4: Team Drives, ACL Sharing & Internal Share Links
			protected.Mount("/team-drives", sharesSvc.TeamDriveRoutes())
			protected.Mount("/shares", sharesSvc.ShareRoutes())
			protected.Mount("/share-links", sharesSvc.ShareLinkManagementRoutes())

			// Content reports: anyone signed in can file one, only administrators can read them
			protected.Post("/reports", reportsSvc.HandleCreate)

			adminRoutes := adminSvc.Routes()
			adminRoutes.Mount("/files", vfsSvc.ReviewRoutes())
			adminRoutes.Mount("/reports", reportsSvc.AdminRoutes())
			protected.Mount("/admin", adminRoutes)
		})
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           r,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		slog.Info("HERMES API server listening",
			"addr", cfg.ListenAddr,
			"allowed_cidrs", cfg.AllowedCIDRsRaw,
			"storage_root", cfg.StorageRoot,
		)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("server exited unexpectedly", "err", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	slog.Info("shutting down HERMES API server...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}
