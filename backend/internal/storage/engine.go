package storage

import (
	"crypto/sha256"
	"encoding"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
)

var (
	ErrOffsetMismatch   = errors.New("upload offset does not match staged byte count")
	ErrSizeExceeded     = errors.New("upload stream exceeded declared file size")
	ErrIncompleteUpload = errors.New("staged bytes do not match declared total file size")
	ErrChecksumMismatch = errors.New("computed SHA-256 does not match expected checksum")
)

type FinalizedBlob struct {
	BlobUUID     uuid.UUID
	StorageKey   string
	AbsolutePath string
	SHA256Hex    string
	SizeBytes    int64
	DetectedMime string
}

type Engine struct {
	rootDir         string
	stagingDir      string
	blobsDir        string
	tempArchivesDir string
}

func NewEngine(rootDir string) (*Engine, error) {
	e := &Engine{
		rootDir:         rootDir,
		stagingDir:      filepath.Join(rootDir, "staging"),
		blobsDir:        filepath.Join(rootDir, "blobs"),
		tempArchivesDir: filepath.Join(rootDir, "temp_archives"),
	}
	for _, d := range []struct {
		path string
		perm os.FileMode
	}{
		{e.stagingDir, 0o750},
		{e.blobsDir, 0o755}, // 0755 so read-only Nginx worker can traverse for X-Accel-Redirect
		{e.tempArchivesDir, 0o750},
	} {
		if err := os.MkdirAll(d.path, d.perm); err != nil {
			return nil, fmt.Errorf("init storage dir %s: %w", d.path, err)
		}
		_ = os.Chmod(d.path, d.perm)
	}
	return e, nil
}

func (e *Engine) StagingFilePath(stagingKey string) string {
	return filepath.Join(e.stagingDir, filepath.Base(stagingKey)+".part")
}

func (e *Engine) stagingHashStatePath(stagingKey string) string {
	return filepath.Join(e.stagingDir, filepath.Base(stagingKey)+".sha256")
}

func (e *Engine) BlobFilePath(storageKey string) string {
	return filepath.Join(e.blobsDir, filepath.FromSlash(storageKey))
}

// CreateStaging initializes an empty .part file and an empty incremental SHA-256 state file.
func (e *Engine) CreateStaging(stagingKey string) error {
	partPath := e.StagingFilePath(stagingKey)
	f, err := os.OpenFile(partPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	_ = f.Close()

	h := sha256.New()
	return e.saveHashState(stagingKey, h)
}

// StagedSize returns the exact on-disk size of an active staging file.
func (e *Engine) StagedSize(stagingKey string) (int64, error) {
	st, err := os.Stat(e.StagingFilePath(stagingKey))
	if err != nil {
		return 0, err
	}
	return st.Size(), nil
}

// WriteChunk appends bytes strictly at expectedOffset, updating the persisted 108-byte SHA-256 state.
func (e *Engine) WriteChunk(stagingKey string, expectedOffset, totalDeclaredSize int64, body io.Reader, maxChunkBytes int64) (int64, error) {
	partPath := e.StagingFilePath(stagingKey)
	f, err := os.OpenFile(partPath, os.O_RDWR, 0o640)
	if err != nil {
		return 0, err
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil {
		return 0, err
	}
	if st.Size() != expectedOffset {
		return st.Size(), ErrOffsetMismatch
	}

	remainingFileBytes := totalDeclaredSize - expectedOffset
	if remainingFileBytes < 0 {
		return st.Size(), ErrSizeExceeded
	}

	h, err := e.loadOrRebuildHashState(stagingKey, f, expectedOffset)
	if err != nil {
		return st.Size(), err
	}

	if _, err := f.Seek(expectedOffset, io.SeekStart); err != nil {
		return st.Size(), err
	}

	limit := maxChunkBytes
	if remainingFileBytes+1 < limit {
		limit = remainingFileBytes + 1
	}

	lr := io.LimitReader(body, limit+1)
	buf := make([]byte, 256*1024)
	var written int64

	for {
		nr, rerr := lr.Read(buf)
		if nr > 0 {
			if written+int64(nr) > remainingFileBytes {
				_ = f.Truncate(expectedOffset)
				return expectedOffset, ErrSizeExceeded
			}
			if written+int64(nr) > maxChunkBytes {
				_ = f.Truncate(expectedOffset)
				return expectedOffset, fmt.Errorf("chunk exceeds maximum allowed chunk size (%d bytes)", maxChunkBytes)
			}
			nw, werr := f.Write(buf[:nr])
			if werr != nil {
				_ = f.Truncate(expectedOffset)
				return expectedOffset, werr
			}
			if nw != nr {
				_ = f.Truncate(expectedOffset)
				return expectedOffset, io.ErrShortWrite
			}
			_, _ = h.Write(buf[:nr])
			written += int64(nr)
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			// Partial network drop: keep valid prefix written so far and persist matching hash state!
			newOffset := expectedOffset + written
			_ = f.Truncate(newOffset)
			_ = f.Sync()
			_ = e.saveHashState(stagingKey, h)
			return newOffset, rerr
		}
	}

	newOffset := expectedOffset + written
	if err := e.saveHashState(stagingKey, h); err != nil {
		return newOffset, err
	}
	return newOffset, nil
}

// Finalize validates size & optional expected SHA-256, sniffs MIME type, fsyncs,
// and atomically renames the staged file into 2-level hex-sharded blobs/xx/yy/<uuid>.
func (e *Engine) Finalize(stagingKey, originalFilename string, expectedTotalSize int64, expectedSHA256 string) (*FinalizedBlob, error) {
	partPath := e.StagingFilePath(stagingKey)
	f, err := os.OpenFile(partPath, os.O_RDWR, 0o640)
	if err != nil {
		return nil, err
	}

	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	if st.Size() != expectedTotalSize {
		_ = f.Close()
		return nil, ErrIncompleteUpload
	}

	h, err := e.loadOrRebuildHashState(stagingKey, f, st.Size())
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	computedHex := hex.EncodeToString(h.Sum(nil))

	if expectedSHA256 != "" && !strings.EqualFold(strings.TrimSpace(expectedSHA256), computedHex) {
		_ = f.Close()
		return nil, ErrChecksumMismatch
	}

	// Sniff first 512 bytes for accurate MIME detection
	headerBuf := make([]byte, 512)
	nRead, _ := f.ReadAt(headerBuf, 0)
	detectedMime := detectSafeMime(originalFilename, headerBuf[:nRead])

	if err := f.Sync(); err != nil {
		_ = f.Close()
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}

	blobID := uuid.New()
	idHex := strings.ReplaceAll(blobID.String(), "-", "")
	shard1 := idHex[:2]
	shard2 := idHex[2:4]
	storageKey := fmt.Sprintf("%s/%s/%s", shard1, shard2, blobID.String())

	targetDir := filepath.Join(e.blobsDir, shard1, shard2)
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return nil, err
	}
	_ = os.Chmod(filepath.Join(e.blobsDir, shard1), 0o755)
	_ = os.Chmod(targetDir, 0o755)

	targetPath := filepath.Join(targetDir, blobID.String())
	if err := os.Chmod(partPath, 0o644); err != nil {
		return nil, err
	}
	if err := os.Rename(partPath, targetPath); err != nil {
		return nil, fmt.Errorf("atomic rename to blobs: %w", err)
	}
	_ = os.Remove(e.stagingHashStatePath(stagingKey))

	return &FinalizedBlob{
		BlobUUID:     blobID,
		StorageKey:   storageKey,
		AbsolutePath: targetPath,
		SHA256Hex:    computedHex,
		SizeBytes:    st.Size(),
		DetectedMime: detectedMime,
	}, nil
}

// StreamDirectToBlob streams a single-request CLI upload (curl -T) straight into staging
// with on-the-fly SHA-256 hashing and atomically commits to blobs/.
func (e *Engine) StreamDirectToBlob(r io.Reader, originalFilename string, maxBytes int64, expectedSHA256 string) (*FinalizedBlob, error) {
	tempKey := "direct_" + uuid.New().String()
	partPath := e.StagingFilePath(tempKey)

	f, err := os.OpenFile(partPath, os.O_CREATE|os.O_TRUNC|os.O_RDWR, 0o640)
	if err != nil {
		return nil, err
	}
	cleanup := true
	defer func() {
		_ = f.Close()
		if cleanup {
			_ = os.Remove(partPath)
		}
	}()

	h := sha256.New()
	lr := io.LimitReader(r, maxBytes+1)
	buf := make([]byte, 256*1024)
	var total int64
	var headSample []byte

	for {
		nr, rerr := lr.Read(buf)
		if nr > 0 {
			total += int64(nr)
			if total > maxBytes {
				return nil, ErrSizeExceeded
			}
			if len(headSample) < 512 {
				need := 512 - len(headSample)
				if nr < need {
					need = nr
				}
				headSample = append(headSample, buf[:need]...)
			}
			if _, werr := f.Write(buf[:nr]); werr != nil {
				return nil, werr
			}
			_, _ = h.Write(buf[:nr])
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			return nil, rerr
		}
	}

	computedHex := hex.EncodeToString(h.Sum(nil))
	if expectedSHA256 != "" && !strings.EqualFold(strings.TrimSpace(expectedSHA256), computedHex) {
		return nil, ErrChecksumMismatch
	}

	if err := f.Sync(); err != nil {
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}

	blobID := uuid.New()
	idHex := strings.ReplaceAll(blobID.String(), "-", "")
	shard1 := idHex[:2]
	shard2 := idHex[2:4]
	storageKey := fmt.Sprintf("%s/%s/%s", shard1, shard2, blobID.String())

	targetDir := filepath.Join(e.blobsDir, shard1, shard2)
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return nil, err
	}
	_ = os.Chmod(filepath.Join(e.blobsDir, shard1), 0o755)
	_ = os.Chmod(targetDir, 0o755)

	targetPath := filepath.Join(targetDir, blobID.String())
	if err := os.Chmod(partPath, 0o644); err != nil {
		return nil, err
	}
	if err := os.Rename(partPath, targetPath); err != nil {
		return nil, err
	}
	cleanup = false

	return &FinalizedBlob{
		BlobUUID:     blobID,
		StorageKey:   storageKey,
		AbsolutePath: targetPath,
		SHA256Hex:    computedHex,
		SizeBytes:    total,
		DetectedMime: detectSafeMime(originalFilename, headSample),
	}, nil
}

func (e *Engine) DeleteStaging(stagingKey string) {
	_ = os.Remove(e.StagingFilePath(stagingKey))
	_ = os.Remove(e.stagingHashStatePath(stagingKey))
}

func (e *Engine) DeleteBlob(storageKey string) error {
	if storageKey == "" {
		return nil
	}
	err := os.Remove(e.BlobFilePath(storageKey))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func (e *Engine) saveHashState(stagingKey string, h hash.Hash) error {
	m, ok := h.(encoding.BinaryMarshaler)
	if !ok {
		return nil
	}
	state, err := m.MarshalBinary()
	if err != nil {
		return err
	}
	tmp := e.stagingHashStatePath(stagingKey) + ".tmp"
	if err := os.WriteFile(tmp, state, 0o640); err != nil {
		return err
	}
	return os.Rename(tmp, e.stagingHashStatePath(stagingKey))
}

func (e *Engine) loadOrRebuildHashState(stagingKey string, f *os.File, expectedOffset int64) (hash.Hash, error) {
	h := sha256.New()
	if expectedOffset == 0 {
		return h, nil
	}
	if raw, err := os.ReadFile(e.stagingHashStatePath(stagingKey)); err == nil {
		if u, ok := h.(encoding.BinaryUnmarshaler); ok {
			if err := u.UnmarshalBinary(raw); err == nil {
				return h, nil
			}
		}
	}
	// Fallback: re-hash prefix from disk if state file was lost
	h.Reset()
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	if _, err := io.CopyN(h, f, expectedOffset); err != nil {
		return nil, err
	}
	return h, nil
}

func detectSafeMime(filename string, sample []byte) string {
	ext := strings.ToLower(filepath.Ext(filename))
	switch ext {
	case ".md", ".markdown":
		return "text/markdown"
	case ".json":
		return "application/json"
	case ".yaml", ".yml":
		return "application/x-yaml"
	case ".go", ".rs", ".py", ".ts", ".tsx", ".js", ".jsx", ".c", ".cpp", ".h", ".hpp", ".sql", ".sh", ".toml", ".ini", ".log", ".csv":
		return "text/plain"
	case ".pdf":
		return "application/pdf"
	case ".zip":
		return "application/zip"
	case ".iso":
		return "application/x-iso9660-image"
	}

	if len(sample) > 0 {
		sniffed := http.DetectContentType(sample)
		if idx := strings.Index(sniffed, ";"); idx != -1 {
			sniffed = strings.TrimSpace(sniffed[:idx])
		}
		if sniffed != "application/octet-stream" {
			return sniffed
		}
	}
	if byExt := mime.TypeByExtension(ext); byExt != "" {
		if idx := strings.Index(byExt, ";"); idx != -1 {
			byExt = strings.TrimSpace(byExt[:idx])
		}
		return byExt
	}
	return "application/octet-stream"
}
