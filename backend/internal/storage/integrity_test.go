package storage

import (
	"bytes"
	"context"
	"os"
	"testing"
)

func TestVerifyBlobFindsDamage(t *testing.T) {
	eng, err := NewEngine(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	content := bytes.Repeat([]byte("hermes"), 1<<20)
	fb, err := eng.StreamDirectToBlob(bytes.NewReader(content), "a.bin", 1<<30, "")
	if err != nil {
		t.Fatal(err)
	}
	expect := func(want string) {
		t.Helper()
		got, err := eng.VerifyBlob(context.Background(), fb.StorageKey, fb.SHA256Hex, fb.SizeBytes, 1<<40)
		if err != nil || got != want {
			t.Fatalf("got %q, %v; want %q", got, err, want)
		}
	}
	expect("")

	flipped := bytes.Clone(content)
	flipped[len(flipped)-1] ^= 1
	if err := os.WriteFile(fb.AbsolutePath, flipped, 0o644); err != nil {
		t.Fatal(err)
	}
	expect("changed")

	if err := os.Truncate(fb.AbsolutePath, 10); err != nil {
		t.Fatal(err)
	}
	expect("wrong_size")

	if err := os.Remove(fb.AbsolutePath); err != nil {
		t.Fatal(err)
	}
	expect("missing")

	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := os.WriteFile(fb.AbsolutePath, content, 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := eng.VerifyBlob(cancelled, fb.StorageKey, fb.SHA256Hex, fb.SizeBytes, 1<<40); err == nil || got != "" {
		t.Fatalf("an interrupted check must not report a result, got %q, %v", got, err)
	}
}
