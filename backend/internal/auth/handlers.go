package auth

import (
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"hermes/backend/internal/audit"
	"hermes/backend/internal/config"
	"hermes/backend/internal/db"
	"hermes/backend/internal/httputil"
	"hermes/backend/internal/middleware"
	"hermes/backend/internal/security"
)

type Service struct {
	pool    *pgxpool.Pool
	cfg     *config.Config
	auditor *audit.Logger

	mu       sync.Mutex
	attempts map[string][]time.Time
}

func NewService(pool *pgxpool.Pool, cfg *config.Config, auditor *audit.Logger) *Service {
	return &Service{
		pool:     pool,
		cfg:      cfg,
		auditor:  auditor,
		attempts: make(map[string][]time.Time),
	}
}

func (s *Service) checkLoginRateLimit(ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now()
	cutoff := now.Add(-5 * time.Minute)
	if len(s.attempts) > 4096 {
		s.attempts = make(map[string][]time.Time)
	}

	recent := s.attempts[ip][:0]
	for _, ts := range s.attempts[ip] {
		if ts.After(cutoff) {
			recent = append(recent, ts)
		}
	}
	s.attempts[ip] = recent
	return len(recent) < 12 // Max 12 failed attempts per IP in 5 minutes
}

func (s *Service) recordFailedAttempt(ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.attempts[ip] = append(s.attempts[ip], time.Now())
}

func (s *Service) clearFailedAttempts(ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.attempts, ip)
}

type loginRequest struct {
	Identifier string `json:"identifier"` // username or email
	Password   string `json:"password"`
}

func (s *Service) HandleLogin(w http.ResponseWriter, r *http.Request) {
	ip := middleware.ClientIP(r.Context())
	if !s.checkLoginRateLimit(ip) {
		httputil.WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many failed sign-in attempts. Please wait 5 minutes.")
		return
	}

	var req loginRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid login payload")
		return
	}

	ident := strings.ToLower(strings.TrimSpace(req.Identifier))
	if ident == "" || req.Password == "" {
		httputil.WriteError(w, http.StatusBadRequest, "MISSING_CREDENTIALS", "Username/email and password are required")
		return
	}

	var (
		userID       uuid.UUID
		username     string
		email        string
		displayName  string
		passwordHash string
		role         string
		quotaBytes   int64
		usedBytes    int64
		isActive     bool
		mustChange   bool
	)

	err := s.pool.QueryRow(r.Context(), `
		SELECT
			id, username, email, display_name, password_hash,
			role, quota_bytes, used_bytes, is_active, must_change_password
		FROM users
		WHERE LOWER(username) = $1 OR LOWER(email) = $1
	`, ident).Scan(
		&userID, &username, &email, &displayName, &passwordHash,
		&role, &quotaBytes, &usedBytes, &isActive, &mustChange,
	)
	if err != nil {
		s.recordFailedAttempt(ip)
		s.auditor.Record(r.Context(), audit.Event{
			ActorUsername: ident,
			IPAddress:     ip,
			UserAgent:     r.UserAgent(),
			Action:        "auth.login_failed",
			TargetType:    "user",
			TargetName:    ident,
			Metadata:      map[string]any{"reason": "unknown_identifier"},
		})
		httputil.WriteError(w, http.StatusUnauthorized, "INVALID_CREDENTIALS", "Invalid username or password")
		return
	}

	ok, err := security.VerifyPassword(req.Password, passwordHash)
	if err != nil || !ok {
		s.recordFailedAttempt(ip)
		s.auditor.Record(r.Context(), audit.Event{
			ActorUserID:   &userID,
			ActorUsername: username,
			IPAddress:     ip,
			UserAgent:     r.UserAgent(),
			Action:        "auth.login_failed",
			TargetType:    "user",
			TargetID:      userID.String(),
			TargetName:    username,
			Metadata:      map[string]any{"reason": "bad_password"},
		})
		httputil.WriteError(w, http.StatusUnauthorized, "INVALID_CREDENTIALS", "Invalid username or password")
		return
	}

	if !isActive {
		httputil.WriteError(w, http.StatusForbidden, "ACCOUNT_DISABLED", "Account has been disabled by an administrator")
		return
	}

	s.clearFailedAttempts(ip)

	rawSessionToken, err := security.GenerateRandomToken(32)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to generate session token")
		return
	}
	csrfToken, err := security.GenerateRandomToken(24)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to generate CSRF token")
		return
	}

	expiresAt := time.Now().Add(s.cfg.SessionTTL)
	_, err = s.pool.Exec(r.Context(), `
		INSERT INTO user_sessions (user_id, token_hash, csrf_token, ip_address, user_agent, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, userID, security.HashTokenSHA256(rawSessionToken), csrfToken, ip, r.UserAgent(), expiresAt)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to persist session")
		return
	}

	_, _ = s.pool.Exec(r.Context(), `
		UPDATE users SET last_login_at = NOW(), last_login_ip = $2 WHERE id = $1
	`, userID, ip)

	http.SetCookie(w, &http.Cookie{
		Name:     middleware.SessionCookieName,
		Value:    rawSessionToken,
		Path:     "/",
		Expires:  expiresAt,
		MaxAge:   int(s.cfg.SessionTTL.Seconds()),
		HttpOnly: true,
		Secure:   s.cfg.SecureCookies,
		SameSite: http.SameSiteStrictMode,
	})

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &userID,
		ActorUsername: username,
		IPAddress:     ip,
		UserAgent:     r.UserAgent(),
		Action:        "auth.login_success",
		TargetType:    "user",
		TargetID:      userID.String(),
		TargetName:    username,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"user": map[string]any{
			"id":                   userID,
			"username":             username,
			"email":                email,
			"display_name":         displayName,
			"role":                 role,
			"quota_bytes":          quotaBytes,
			"used_bytes":           usedBytes,
			"must_change_password": mustChange,
		},
		"csrf_token": csrfToken,
	})
}

func (s *Service) HandleLogout(w http.ResponseWriter, r *http.Request) {
	p, ok := middleware.CurrentPrincipal(r.Context())
	if ok && p.SessionID != nil {
		_, _ = s.pool.Exec(r.Context(), `DELETE FROM user_sessions WHERE id = $1`, *p.SessionID)
		s.auditor.Record(r.Context(), audit.Event{
			ActorUserID:   &p.UserID,
			ActorUsername: p.Username,
			IPAddress:     middleware.ClientIP(r.Context()),
			UserAgent:     r.UserAgent(),
			Action:        "auth.logout",
			TargetType:    "user",
			TargetID:      p.UserID.String(),
			TargetName:    p.Username,
		})
	}

	http.SetCookie(w, &http.Cookie{
		Name:     middleware.SessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.cfg.SecureCookies,
		SameSite: http.SameSiteStrictMode,
	})
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "logged_out"})
}

func (s *Service) HandleMe(w http.ResponseWriter, r *http.Request) {
	p, ok := middleware.CurrentPrincipal(r.Context())
	if !ok {
		httputil.WriteError(w, http.StatusUnauthorized, "AUTH_REQUIRED", "Authentication required")
		return
	}

	rows, err := s.pool.Query(r.Context(), `
		SELECT g.id, g.name, gm.role
		FROM group_members gm
		JOIN groups g ON g.id = gm.group_id
		WHERE gm.user_id = $1
		ORDER BY g.name ASC
	`, p.UserID)
	type groupMembership struct {
		ID   uuid.UUID `json:"id"`
		Name string    `json:"name"`
		Role string    `json:"role"`
	}
	groups := make([]groupMembership, 0)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var gm groupMembership
			if err := rows.Scan(&gm.ID, &gm.Name, &gm.Role); err == nil {
				groups = append(groups, gm)
			}
		}
	}

	rtSettings, _ := db.LoadRuntimeSettings(r.Context(), s.pool, s.cfg)

	var bio string
	var avatarUpdatedAt *time.Time
	_ = s.pool.QueryRow(r.Context(),
		`SELECT bio, avatar_updated_at FROM users WHERE id = $1`, p.UserID,
	).Scan(&bio, &avatarUpdatedAt)

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"user": map[string]any{
			"id":                   p.UserID,
			"username":             p.Username,
			"email":                p.Email,
			"display_name":         p.DisplayName,
			"role":                 p.Role,
			"quota_bytes":          p.QuotaBytes,
			"used_bytes":           p.UsedBytes,
			"must_change_password": p.MustChangePassword,
			"auth_method":          p.AuthMethod,
			"groups":               groups,
			"bio":                  bio,
			"avatar_updated_at":    avatarUpdatedAt,
			"has_avatar":           avatarUpdatedAt != nil,
		},
		"csrf_token": p.CSRFToken,
		"client_ip":  middleware.ClientIP(r.Context()),
		"capabilities": map[string]any{
			"chunk_size_bytes":        s.cfg.UploadChunkSizeBytes,
			"max_upload_size_bytes":   rtSettings.MaxUploadSizeBytes,
			"default_conflict_policy": rtSettings.DefaultConflictPolicy,
			"trash_retention_days":    rtSettings.TrashRetentionDays,
		},
	})
}

type changePasswordRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

func (s *Service) HandleChangePassword(w http.ResponseWriter, r *http.Request) {
	p, ok := middleware.CurrentPrincipal(r.Context())
	if !ok {
		httputil.WriteError(w, http.StatusUnauthorized, "AUTH_REQUIRED", "Authentication required")
		return
	}

	var req changePasswordRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid password payload")
		return
	}

	if len(req.NewPassword) < 10 {
		httputil.WriteError(w, http.StatusBadRequest, "WEAK_PASSWORD", "New password must be at least 10 characters long")
		return
	}
	if req.NewPassword == req.CurrentPassword {
		httputil.WriteError(w, http.StatusBadRequest, "SAME_PASSWORD", "New password must differ from your current password")
		return
	}

	var currentHash string
	if err := s.pool.QueryRow(r.Context(), `SELECT password_hash FROM users WHERE id = $1`, p.UserID).Scan(&currentHash); err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Unable to verify user record")
		return
	}

	valid, err := security.VerifyPassword(req.CurrentPassword, currentHash)
	if err != nil || !valid {
		httputil.WriteError(w, http.StatusUnauthorized, "INVALID_PASSWORD", "Current password is incorrect")
		return
	}

	newHash, err := security.HashPassword(req.NewPassword)
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_PASSWORD", err.Error())
		return
	}

	_, err = s.pool.Exec(r.Context(), `
		UPDATE users
		SET password_hash = $2, must_change_password = FALSE, updated_at = NOW()
		WHERE id = $1
	`, p.UserID, newHash)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to update password")
		return
	}

	// Revoke all other browser sessions for this user except the active session
	if p.SessionID != nil {
		_, _ = s.pool.Exec(r.Context(), `DELETE FROM user_sessions WHERE user_id = $1 AND id <> $2`, p.UserID, *p.SessionID)
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "auth.password_changed",
		TargetType:    "user",
		TargetID:      p.UserID.String(),
		TargetName:    p.Username,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "password_updated"})
}

// --- Profile (display name, bio, avatar) -------------------------------------

type updateProfileRequest struct {
	DisplayName *string `json:"display_name"`
	Bio         *string `json:"bio"`
}

const maxBioLen = 500

// HandleUpdateProfile lets a signed-in user edit their own display name and bio.
func (s *Service) HandleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	p, ok := middleware.CurrentPrincipal(r.Context())
	if !ok {
		httputil.WriteError(w, http.StatusUnauthorized, "AUTH_REQUIRED", "Authentication required")
		return
	}

	var req updateProfileRequest
	if err := httputil.DecodeJSON(w, r, &req, 8*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid profile payload")
		return
	}

	displayName := strings.TrimSpace(p.DisplayName)
	if req.DisplayName != nil {
		displayName = strings.TrimSpace(*req.DisplayName)
		if displayName == "" {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", "Display name cannot be empty")
			return
		}
		if len(displayName) > 120 {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", "Display name is too long (max 120 characters)")
			return
		}
	}

	bio := ""
	setBio := req.Bio != nil
	if setBio {
		bio = strings.TrimSpace(*req.Bio)
		if len(bio) > maxBioLen {
			httputil.WriteError(w, http.StatusBadRequest, "INVALID_BIO", "Bio is too long (max 500 characters)")
			return
		}
	}

	if setBio {
		_, err := s.pool.Exec(r.Context(), `
			UPDATE users SET display_name = $2, bio = $3, updated_at = NOW() WHERE id = $1
		`, p.UserID, displayName, bio)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to update profile")
			return
		}
	} else {
		_, err := s.pool.Exec(r.Context(), `
			UPDATE users SET display_name = $2, updated_at = NOW() WHERE id = $1
		`, p.UserID, displayName)
		if err != nil {
			httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to update profile")
			return
		}
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "auth.profile_updated",
		TargetType:    "user",
		TargetID:      p.UserID.String(),
		TargetName:    p.Username,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "profile_updated"})
}

const maxAvatarBytes = 2 * 1024 * 1024 // 2 MiB

var allowedAvatarMimes = map[string]bool{
	"image/png":  true,
	"image/jpeg": true,
	"image/webp": true,
	"image/gif":  true,
}

// HandleUploadAvatar stores the raw image bytes sent in the request body.
// The client sets Content-Type to the image's MIME type.
func (s *Service) HandleUploadAvatar(w http.ResponseWriter, r *http.Request) {
	p, ok := middleware.CurrentPrincipal(r.Context())
	if !ok {
		httputil.WriteError(w, http.StatusUnauthorized, "AUTH_REQUIRED", "Authentication required")
		return
	}

	mime := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0]))
	if !allowedAvatarMimes[mime] {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_IMAGE", "Avatar must be a PNG, JPEG, WEBP or GIF image")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxAvatarBytes)
	data, err := io.ReadAll(r.Body)
	if err != nil {
		httputil.WriteError(w, http.StatusRequestEntityTooLarge, "IMAGE_TOO_LARGE", "Avatar image exceeds the 2 MB limit")
		return
	}
	if len(data) == 0 {
		httputil.WriteError(w, http.StatusBadRequest, "EMPTY_IMAGE", "No image data received")
		return
	}

	_, err = s.pool.Exec(r.Context(), `
		UPDATE users SET avatar_data = $2, avatar_mime = $3, avatar_updated_at = NOW(), updated_at = NOW()
		WHERE id = $1
	`, p.UserID, data, mime)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to store avatar")
		return
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "avatar_updated"})
}

// HandleDeleteAvatar clears the user's avatar.
func (s *Service) HandleDeleteAvatar(w http.ResponseWriter, r *http.Request) {
	p, ok := middleware.CurrentPrincipal(r.Context())
	if !ok {
		httputil.WriteError(w, http.StatusUnauthorized, "AUTH_REQUIRED", "Authentication required")
		return
	}
	_, err := s.pool.Exec(r.Context(), `
		UPDATE users SET avatar_data = NULL, avatar_mime = NULL, avatar_updated_at = NULL, updated_at = NOW()
		WHERE id = $1
	`, p.UserID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to remove avatar")
		return
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "avatar_removed"})
}

// HandleGetAvatar serves a user's avatar image by user id. Any authenticated
// user may view any other user's avatar (needed to render shares, members, etc).
func (s *Service) HandleGetAvatar(w http.ResponseWriter, r *http.Request) {
	idStr := chi.URLParam(r, "id")
	uid, err := uuid.Parse(idStr)
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid user id")
		return
	}

	var data []byte
	var mime *string
	var updatedAt *time.Time
	err = s.pool.QueryRow(r.Context(),
		`SELECT avatar_data, avatar_mime, avatar_updated_at FROM users WHERE id = $1`, uid,
	).Scan(&data, &mime, &updatedAt)
	if err != nil || len(data) == 0 || mime == nil {
		httputil.WriteError(w, http.StatusNotFound, "NO_AVATAR", "No avatar set")
		return
	}

	w.Header().Set("Content-Type", *mime)
	w.Header().Set("Cache-Control", "private, max-age=60")
	if updatedAt != nil {
		w.Header().Set("ETag", `"`+updatedAt.UTC().Format(time.RFC3339Nano)+`"`)
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

// --- Personal Access Tokens (for internal CLI / curl transfers) --------------

type createPATRequest struct {
	Name          string   `json:"name"`
	Scopes        []string `json:"scopes"`
	ExpiresInDays *int     `json:"expires_in_days"`
}

func (s *Service) HandleListTokens(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	rows, err := s.pool.Query(r.Context(), `
		SELECT id, name, token_prefix, scopes, expires_at, last_used_at, last_used_ip, revoked_at, created_at
		FROM personal_access_tokens
		WHERE user_id = $1
		ORDER BY created_at DESC
	`, p.UserID)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to query tokens")
		return
	}
	defer rows.Close()

	type patItem struct {
		ID          uuid.UUID  `json:"id"`
		Name        string     `json:"name"`
		TokenPrefix string     `json:"token_prefix"`
		Scopes      []string   `json:"scopes"`
		ExpiresAt   *time.Time `json:"expires_at"`
		LastUsedAt  *time.Time `json:"last_used_at"`
		LastUsedIP  *string    `json:"last_used_ip"`
		RevokedAt   *time.Time `json:"revoked_at"`
		CreatedAt   time.Time  `json:"created_at"`
	}

	items := make([]patItem, 0)
	for rows.Next() {
		var it patItem
		if err := rows.Scan(
			&it.ID, &it.Name, &it.TokenPrefix, &it.Scopes,
			&it.ExpiresAt, &it.LastUsedAt, &it.LastUsedIP, &it.RevokedAt, &it.CreatedAt,
		); err == nil {
			items = append(items, it)
		}
	}
	httputil.WriteJSON(w, http.StatusOK, map[string]any{"tokens": items})
}

func (s *Service) HandleCreateToken(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())

	var req createPATRequest
	if err := httputil.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Invalid token payload")
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" || len(name) > 80 {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_NAME", "Token name must be 1–80 characters")
		return
	}

	scopes := make([]string, 0, 2)
	if len(req.Scopes) == 0 {
		scopes = []string{"read", "write"}
	} else {
		for _, sc := range req.Scopes {
			switch sc {
			case "read", "write":
				scopes = append(scopes, sc)
			default:
				httputil.WriteError(w, http.StatusBadRequest, "INVALID_SCOPE", "Supported scopes are 'read' and 'write'")
				return
			}
		}
	}

	var expiresAt *time.Time
	if req.ExpiresInDays != nil && *req.ExpiresInDays > 0 {
		t := time.Now().Add(time.Duration(*req.ExpiresInDays) * 24 * time.Hour)
		expiresAt = &t
	}

	plain, prefix, hashHex, err := security.GeneratePersonalAccessToken()
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to generate token")
		return
	}

	var id uuid.UUID
	var createdAt time.Time
	err = s.pool.QueryRow(r.Context(), `
		INSERT INTO personal_access_tokens (user_id, name, token_prefix, token_hash, scopes, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6)
		RETURNING id, created_at
	`, p.UserID, name, prefix, hashHex, scopes, expiresAt).Scan(&id, &createdAt)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to save personal access token")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "auth.pat_created",
		TargetType:    "pat",
		TargetID:      id.String(),
		TargetName:    name,
	})

	httputil.WriteJSON(w, http.StatusCreated, map[string]any{
		"id":           id,
		"name":         name,
		"token":        plain, // Shown once!
		"token_prefix": prefix,
		"scopes":       scopes,
		"expires_at":   expiresAt,
		"created_at":   createdAt,
	})
}

func (s *Service) HandleRevokeToken(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	tokenID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		httputil.WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid token ID")
		return
	}

	var name string
	err = s.pool.QueryRow(r.Context(), `
		UPDATE personal_access_tokens
		SET revoked_at = NOW()
		WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
		RETURNING name
	`, tokenID, p.UserID).Scan(&name)
	if err != nil {
		httputil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "Active token not found")
		return
	}

	s.auditor.Record(r.Context(), audit.Event{
		ActorUserID:   &p.UserID,
		ActorUsername: p.Username,
		IPAddress:     middleware.ClientIP(r.Context()),
		UserAgent:     r.UserAgent(),
		Action:        "auth.pat_revoked",
		TargetType:    "pat",
		TargetID:      tokenID.String(),
		TargetName:    name,
	})

	httputil.WriteJSON(w, http.StatusOK, map[string]any{"status": "revoked"})
}

// HandleDirectoryTargets returns active internal colleagues and groups so users can share files/folders.
func (s *Service) HandleDirectoryTargets(w http.ResponseWriter, r *http.Request) {
	p, _ := middleware.CurrentPrincipal(r.Context())
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))

	userRows, err := s.pool.Query(r.Context(), `
		SELECT id, username, display_name, email
		FROM users
		WHERE is_active = TRUE
		  AND id <> $1
		  AND ($2 = '' OR LOWER(username) LIKE '%' || $2 || '%' OR LOWER(display_name) LIKE '%' || $2 || '%' OR LOWER(email) LIKE '%' || $2 || '%')
		ORDER BY display_name ASC
		LIMIT 30
	`, p.UserID, q)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to query users directory")
		return
	}
	defer userRows.Close()

	type userTarget struct {
		ID          uuid.UUID `json:"id"`
		Username    string    `json:"username"`
		DisplayName string    `json:"display_name"`
		Email       string    `json:"email"`
	}
	users := make([]userTarget, 0)
	for userRows.Next() {
		var ut userTarget
		if err := userRows.Scan(&ut.ID, &ut.Username, &ut.DisplayName, &ut.Email); err == nil {
			users = append(users, ut)
		}
	}

	groupRows, err := s.pool.Query(r.Context(), `
		SELECT g.id, g.name, g.description, COUNT(gm.user_id) AS member_count
		FROM groups g
		LEFT JOIN group_members gm ON gm.group_id = g.id
		WHERE ($1 = '' OR LOWER(g.name) LIKE '%' || $1 || '%')
		GROUP BY g.id
		ORDER BY g.name ASC
		LIMIT 30
	`, q)
	if err != nil {
		httputil.WriteError(w, http.StatusInternalServerError, "DB_ERROR", "Failed to query groups directory")
		return
	}
	defer groupRows.Close()

	type groupTarget struct {
		ID          uuid.UUID `json:"id"`
		Name        string    `json:"name"`
		Description string    `json:"description"`
		MemberCount int       `json:"member_count"`
	}
	groups := make([]groupTarget, 0)
	for groupRows.Next() {
		var gt groupTarget
		if err := groupRows.Scan(&gt.ID, &gt.Name, &gt.Description, &gt.MemberCount); err == nil {
			groups = append(groups, gt)
		}
	}

	httputil.WriteJSON(w, http.StatusOK, map[string]any{
		"users":  users,
		"groups": groups,
	})
}
