package security

import (
	"sync"
	"time"
)

// AttemptLimiter bounds password guesses, both per client address and per target
// (an account or a link) across all addresses. It is kept in memory.
type AttemptLimiter struct {
	window       time.Duration
	maxPerIP     int
	maxPerTarget int
	now          func() time.Time

	mu       sync.Mutex
	attempts []attempt // oldest first
}

type attempt struct {
	at     time.Time
	ip     string
	target string
}

func NewAttemptLimiter(window time.Duration, maxPerIP, maxPerTarget int) *AttemptLimiter {
	return &AttemptLimiter{window: window, maxPerIP: maxPerIP, maxPerTarget: maxPerTarget, now: time.Now}
}

// Reserve counts an attempt before its password is checked, so parallel guesses
// cannot all pass the limit. It reports false, counting nothing, once a limit is
// reached. knownIP skips the per-target limit: without that, anyone could lock an
// account's owner out by failing on purpose from elsewhere.
func (l *AttemptLimiter) Reserve(ip, target string, knownIP bool) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	expired := 0
	for expired < len(l.attempts) && now.Sub(l.attempts[expired].at) >= l.window {
		expired++
	}
	l.attempts = l.attempts[expired:]

	byIP, byTarget := 0, 0
	for _, a := range l.attempts {
		if a.ip == ip {
			byIP++
		}
		if a.target == target {
			byTarget++
		}
	}
	if byIP >= l.maxPerIP || (!knownIP && byTarget >= l.maxPerTarget) {
		return false
	}
	l.attempts = append(l.attempts, attempt{at: now, ip: ip, target: target})
	return true
}

// Succeed forgets this address's attempts on this target only. Attempts on other
// targets stay counted, so signing in to one account never buys guesses at another.
func (l *AttemptLimiter) Succeed(ip, target string) {
	l.mu.Lock()
	defer l.mu.Unlock()

	kept := make([]attempt, 0, len(l.attempts))
	for _, a := range l.attempts {
		if a.ip != ip || a.target != target {
			kept = append(kept, a)
		}
	}
	l.attempts = kept
}
