package shares

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	minLinkPasswordLen = 8
	defaultLinkHours   = 7 * 24

	linkAccessCookie = "hermes_link"
	linkAccessTTL    = 12 * time.Hour
)

// grantLinkAccess remembers that this browser entered the link's password, so a
// plain download address never has to carry it and it stays out of server logs.
func (s *Service) grantLinkAccess(w http.ResponseWriter, rl *resolvedShareLink) {
	expires := strconv.FormatInt(time.Now().Add(linkAccessTTL).Unix(), 10)
	http.SetCookie(w, &http.Cookie{
		Name:     linkAccessCookie,
		Value:    expires + "." + s.signLinkAccess(rl, expires),
		Path:     "/api/v1/public/links/" + rl.Token,
		MaxAge:   int(linkAccessTTL.Seconds()),
		HttpOnly: true,
		Secure:   s.cfg.SecureCookies,
		SameSite: http.SameSiteStrictMode,
	})
}

func (s *Service) hasLinkAccess(r *http.Request, rl *resolvedShareLink) bool {
	cookie, err := r.Cookie(linkAccessCookie)
	if err != nil {
		return false
	}
	expires, signature, _ := strings.Cut(cookie.Value, ".")
	unix, err := strconv.ParseInt(expires, 10, 64)
	if err != nil || time.Now().Unix() >= unix {
		return false
	}
	return hmac.Equal([]byte(signature), []byte(s.signLinkAccess(rl, expires)))
}

// signLinkAccess covers the password hash, so changing a link's password ends
// access granted with the old one.
func (s *Service) signLinkAccess(rl *resolvedShareLink, expires string) string {
	mac := hmac.New(sha256.New, []byte(s.cfg.AppSecretKey))
	mac.Write([]byte(rl.LinkID.String() + "|" + *rl.PasswordHash + "|" + expires))
	return hex.EncodeToString(mac.Sum(nil))
}
