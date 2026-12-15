package security

import (
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestSuccessDoesNotResetGuessesAtOthers(t *testing.T) {
	l := NewAttemptLimiter(5*time.Minute, 12, 20)
	allowed := 0
	for i := 0; i < 50; i++ {
		if l.Reserve("ip", "victim", false) {
			allowed++
		}
		if l.Reserve("ip", "attacker", true) {
			l.Succeed("ip", "attacker")
		}
	}
	if allowed != 12 {
		t.Fatalf("allowed %d guesses, want 12", allowed)
	}
}

func TestTargetLimitAcrossAddresses(t *testing.T) {
	l := NewAttemptLimiter(5*time.Minute, 12, 20)
	allowed := 0
	for i := 0; i < 100; i++ {
		if l.Reserve(fmt.Sprintf("ip%d", i), "victim", false) {
			allowed++
		}
	}
	if allowed != 20 {
		t.Fatalf("allowed %d guesses, want 20", allowed)
	}
	if !l.Reserve("home", "victim", true) {
		t.Fatal("the owner's known address must not be locked out")
	}
	if !l.Reserve("other", "someone", false) {
		t.Fatal("other accounts must not be affected")
	}
}

func TestParallelAttemptsAreCounted(t *testing.T) {
	l := NewAttemptLimiter(5*time.Minute, 12, 20)
	var allowed atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 200; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if l.Reserve("ip", "victim", false) {
				allowed.Add(1)
			}
		}()
	}
	wg.Wait()
	if allowed.Load() != 12 {
		t.Fatalf("allowed %d guesses, want 12", allowed.Load())
	}
}

func TestAttemptsExpire(t *testing.T) {
	l := NewAttemptLimiter(5*time.Minute, 2, 20)
	now := time.Now()
	l.now = func() time.Time { return now }
	l.Reserve("ip", "a", false)
	l.Reserve("ip", "a", false)
	if l.Reserve("ip", "a", false) {
		t.Fatal("third attempt must be blocked")
	}
	now = now.Add(5 * time.Minute)
	if !l.Reserve("ip", "a", false) {
		t.Fatal("attempts must expire")
	}
}
