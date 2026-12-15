package storage

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"testing"
)

func TestResumableChunkedUploadAndIncrementalSHA256(t *testing.T) {
	tmpDir := t.TempDir()
	eng, err := NewEngine(tmpDir)
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}

	// Create 3.5 MiB deterministic payload and split across 3 irregular chunks
	payload := make([]byte, 3*1024*1024+512*1024)
	for i := range payload {
		payload[i] = byte((i*31 + 7) & 0xff)
	}
	sum := sha256.Sum256(payload)
	expectedHex := hex.EncodeToString(sum[:])

	key := "test_session_1"
	if err := eng.CreateStaging(key); err != nil {
		t.Fatalf("CreateStaging: %v", err)
	}

	c1 := payload[:1024*1024]
	c2 := payload[1024*1024 : 2*1024*1024+12345]
	c3 := payload[2*1024*1024+12345:]

	off, err := eng.WriteChunk(key, 0, int64(len(payload)), bytes.NewReader(c1), 16*1024*1024)
	if err != nil || off != int64(len(c1)) {
		t.Fatalf("chunk 1 write failed: off=%d err=%v", off, err)
	}

	// Wrong offset check -> MUST return ErrOffsetMismatch
	if _, err := eng.WriteChunk(key, 0, int64(len(payload)), bytes.NewReader(c2), 16*1024*1024); err != ErrOffsetMismatch {
		t.Fatalf("expected ErrOffsetMismatch on wrong offset, got %v", err)
	}

	off, err = eng.WriteChunk(key, off, int64(len(payload)), bytes.NewReader(c2), 16*1024*1024)
	if err != nil {
		t.Fatalf("chunk 2 write failed: %v", err)
	}

	// Simulate hash state file loss before chunk 3 to test automatic fallback rebuild!
	_ = os.Remove(eng.stagingHashStatePath(key))

	off, err = eng.WriteChunk(key, off, int64(len(payload)), bytes.NewReader(c3), 16*1024*1024)
	if err != nil || off != int64(len(payload)) {
		t.Fatalf("chunk 3 write failed: off=%d err=%v", off, err)
	}

	fb, err := eng.Finalize(key, "custom-build.iso", int64(len(payload)), expectedHex)
	if err != nil {
		t.Fatalf("Finalize: %v", err)
	}
	if fb.SHA256Hex != expectedHex {
		t.Fatalf("SHA-256 mismatch: got %s want %s", fb.SHA256Hex, expectedHex)
	}

	diskBytes, err := os.ReadFile(fb.AbsolutePath)
	if err != nil || !bytes.Equal(diskBytes, payload) {
		t.Fatalf("finalized blob content mismatch")
	}
}
