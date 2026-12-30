// Package imgcomp prepares task images for upload without requiring a native encoder.
package imgcomp

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type Options struct {
	SkipCompress bool
	MaxEdge      int    // Defaults to 2560 pixels.
	Quality      int    // Defaults to 85.
	CwebpPath    string // Empty selects the sibling executable or PATH.
}

type Result struct {
	Data          []byte
	Filename      string
	ContentType   string
	OriginalBytes int
	FinalBytes    int
	Compressed    bool
	Encoder       string
}

// DetectImageFormat returns the MIME type and dotted extension from the file signature.
func DetectImageFormat(data []byte) (contentType string, ext string, ok bool) {
	switch {
	case bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")):
		return "image/png", ".png", true
	case bytes.HasPrefix(data, []byte("\xff\xd8\xff")):
		return "image/jpeg", ".jpg", true
	case bytes.HasPrefix(data, []byte("GIF87a")), bytes.HasPrefix(data, []byte("GIF89a")):
		return "image/gif", ".gif", true
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return "image/webp", ".webp", true
	}
	return "", "", false
}

// IsAnimatedGIF walks blocks until the second image descriptor. Skipping color
// tables and sub-blocks avoids decoding every frame or counting bytes in pixels.
func IsAnimatedGIF(data []byte) bool {
	if kind, _, _ := DetectImageFormat(data); kind != "image/gif" || len(data) < 13 {
		return false
	}
	tableSize := func(flags byte) int {
		if flags&0x80 == 0 {
			return 0
		}
		return 3 << ((flags & 7) + 1)
	}
	seenFrame := false
	for pos := 13 + tableSize(data[10]); pos < len(data); {
		switch data[pos] {
		case 0x2c: // Image descriptor, optional local table and LZW code size.
			if seenFrame {
				return true
			}
			if pos+10 > len(data) {
				return false
			}
			seenFrame = true
			pos += 11 + tableSize(data[pos+9])
		case 0x21: // Extension introducer and label.
			pos += 2
		default: // Trailer or invalid block.
			return false
		}
		for pos < len(data) {
			n := int(data[pos])
			pos += 1 + n
			if n == 0 {
				break
			}
		}
	}
	return false
}

func IsAnimatedWebP(data []byte) bool {
	animated, _ := inspectWebP(data)
	return animated
}

// Animation markers are enough to preserve an input. For encoder output,
// require a complete RIFF container with a still image payload as well.
func inspectWebP(data []byte) (animated, complete bool) {
	if kind, _, _ := DetectImageFormat(data); kind != "image/webp" {
		return false, false
	}
	pos := 12
	hasImage := false
	for pos+8 <= len(data) {
		size := int64(binary.LittleEndian.Uint32(data[pos+4:]))
		switch string(data[pos : pos+4]) {
		case "ANIM", "ANMF":
			return true, false
		case "VP8X":
			if pos+8 < len(data) && data[pos+8]&0x02 != 0 {
				return true, false
			}
		case "VP8 ":
			hasImage = size >= 10
		case "VP8L":
			hasImage = size >= 5
		}
		if size > int64(len(data)-pos-8) {
			return false, false
		}
		pos += 8 + int(size) + int(size&1) // RIFF chunks are padded to even length.
	}
	return false, hasImage && pos == len(data) && binary.LittleEndian.Uint32(data[4:]) == uint32(len(data)-8)
}

// WebP stores the canvas size in the first chunk, with a different packing
// for lossy, lossless and extended images.
func webpDimensions(data []byte) (int, int) {
	if len(data) < 20 {
		return 0, 0
	}
	p := data[20:]
	switch string(data[12:16]) {
	case "VP8 ":
		if len(p) >= 10 && string(p[3:6]) == "\x9d\x01\x2a" {
			return int(binary.LittleEndian.Uint16(p[6:]) & 0x3fff), int(binary.LittleEndian.Uint16(p[8:]) & 0x3fff)
		}
	case "VP8L":
		if len(p) >= 5 && p[0] == 0x2f {
			bits := binary.LittleEndian.Uint32(p[1:])
			return int(bits&0x3fff) + 1, int((bits>>14)&0x3fff) + 1
		}
	case "VP8X":
		if len(p) >= 10 {
			uint24 := func(b []byte) int { return int(b[0]) | int(b[1])<<8 | int(b[2])<<16 }
			return uint24(p[4:]) + 1, uint24(p[7:]) + 1
		}
	}
	return 0, 0
}

func FindCwebp() string {
	if exe, err := os.Executable(); err == nil {
		name := "cwebp"
		if runtime.GOOS == "windows" {
			name += ".exe"
		}
		if path, err := exec.LookPath(filepath.Join(filepath.Dir(exe), name)); err == nil {
			return path
		}
	}
	if path, err := exec.LookPath("cwebp"); err == nil {
		return path
	}
	return ""
}

func PrepareImage(data []byte, filename string, opts Options) (*Result, error) {
	kind, ext, ok := DetectImageFormat(data)
	if !ok {
		return nil, fmt.Errorf("unsupported image format: expected PNG, JPEG, WebP or GIF")
	}
	original := &Result{
		Data: data, Filename: filename, ContentType: kind, Encoder: "none",
		OriginalBytes: len(data), FinalBytes: len(data),
	}
	if opts.SkipCompress || IsAnimatedGIF(data) || IsAnimatedWebP(data) ||
		(kind == "image/webp" && len(data) <= 150*1024) {
		return original, nil
	}
	if opts.MaxEdge <= 0 {
		opts.MaxEdge = 2560
	}
	if opts.Quality <= 0 || opts.Quality > 100 {
		opts.Quality = 85
	}
	if opts.CwebpPath == "" {
		opts.CwebpPath = FindCwebp()
	}

	var width, height int
	if kind == "image/webp" {
		width, height = webpDimensions(data)
	} else {
		cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return nil, fmt.Errorf("invalid %s image: %w", kind, err)
		}
		width, height = cfg.Width, cfg.Height
	}
	choose := func(out []byte, encoder, mime, extension string) *Result {
		if len(out) >= len(data) {
			return original
		}
		return &Result{
			Data: out, Filename: strings.TrimSuffix(filename, filepath.Ext(filename)) + extension,
			ContentType: mime, OriginalBytes: len(data), FinalBytes: len(out),
			Compressed: true, Encoder: encoder,
		}
	}
	if opts.CwebpPath != "" {
		if out := encodeWebP(data, ext, width, height, opts); out != nil {
			return choose(out, "cwebp", "image/webp", ".webp"), nil
		}
	}
	// The standard library cannot decode WebP. Also bound the memory used
	// by the fallback decoder for very large, highly compressed images.
	const maxDecodePixels = 64 << 20
	if kind == "image/webp" || int64(width)*int64(height) > maxDecodePixels {
		return original, nil
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("invalid %s image: %w", kind, err)
	}
	if w, h := scaledSize(img.Bounds().Dx(), img.Bounds().Dy(), opts.MaxEdge); w > 0 {
		img = resizeBilinear(img, w, h)
	}
	var buf bytes.Buffer
	if isOpaque(img) {
		if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: opts.Quality}); err != nil {
			return original, nil
		}
		return choose(buf.Bytes(), "stdlib-jpeg", "image/jpeg", ".jpg"), nil
	}
	if err := (&png.Encoder{CompressionLevel: png.BestCompression}).Encode(&buf, img); err != nil {
		return original, nil
	}
	return choose(buf.Bytes(), "stdlib-png", "image/png", ".png"), nil
}

// scaledSize returns zeroes when no resize is needed or the size is unknown.
func scaledSize(width, height, maxEdge int) (int, int) {
	longest := max(width, height)
	if longest <= maxEdge || min(width, height) <= 0 {
		return 0, 0
	}
	scale := float64(maxEdge) / float64(longest)
	return max(1, int(float64(width)*scale+0.5)), max(1, int(float64(height)*scale+0.5))
}

// encodeWebP returns nil on failure so callers can try the standard library.
func encodeWebP(data []byte, ext string, width, height int, opts Options) []byte {
	in, err := os.CreateTemp("", "wlp-*"+ext)
	if err != nil {
		return nil
	}
	defer os.Remove(in.Name())
	_, err = in.Write(data)
	if in.Close() != nil || err != nil {
		return nil
	}
	out, err := os.CreateTemp("", "wlp-*.webp")
	if err != nil {
		return nil
	}
	defer os.Remove(out.Name())
	if out.Close() != nil {
		return nil
	}
	args := []string{"-quiet", "-q", strconv.Itoa(opts.Quality), "-m", "4"}
	if w, h := scaledSize(width, height, opts.MaxEdge); w > 0 {
		args = append(args, "-resize", strconv.Itoa(w), strconv.Itoa(h))
	}
	args = append(args, in.Name(), "-o", out.Name())
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := exec.CommandContext(ctx, opts.CwebpPath, args...).Run(); err != nil {
		return nil
	}
	f, err := os.Open(out.Name())
	if err != nil {
		return nil
	}
	defer f.Close()
	encoded, err := io.ReadAll(io.LimitReader(f, int64(len(data))))
	if err != nil {
		return nil
	}
	// The bounded read may have stopped early. The size guard will keep the
	// original in that case, so only validate smaller candidates.
	if len(encoded) == len(data) {
		return encoded
	}
	_, complete := inspectWebP(encoded)
	w, h := webpDimensions(encoded)
	if !complete || w == 0 || h == 0 {
		return nil
	}
	return encoded
}

func isOpaque(img image.Image) bool {
	if o, ok := img.(interface{ Opaque() bool }); ok {
		return o.Opaque()
	}
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if _, _, _, a := img.At(x, y).RGBA(); a != 0xffff {
				return false
			}
		}
	}
	return true
}

// Sample at pixel centers and interpolate premultiplied colors to avoid halos
// around transparent edges. This is only called when downscaling.
func resizeBilinear(src image.Image, width, height int) *image.RGBA {
	b := src.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	sx, sy := float64(b.Dx())/float64(width), float64(b.Dy())/float64(height)
	for y := 0; y < height; y++ {
		fy := (float64(y)+0.5)*sy - 0.5
		y0 := b.Min.Y + int(fy)
		y1 := min(y0+1, b.Max.Y-1)
		dy := fy - float64(int(fy))
		for x := 0; x < width; x++ {
			fx := (float64(x)+0.5)*sx - 0.5
			x0 := b.Min.X + int(fx)
			x1 := min(x0+1, b.Max.X-1)
			dx := fx - float64(int(fx))
			r0, g0, b0, a0 := src.At(x0, y0).RGBA()
			r1, g1, b1, a1 := src.At(x1, y0).RGBA()
			r2, g2, b2, a2 := src.At(x0, y1).RGBA()
			r3, g3, b3, a3 := src.At(x1, y1).RGBA()
			blend := func(tl, tr, bl, br uint32) uint8 {
				top := float64(tl)*(1-dx) + float64(tr)*dx
				bottom := float64(bl)*(1-dx) + float64(br)*dx
				return uint8((top*(1-dy)+bottom*dy)/257 + 0.5)
			}
			dst.SetRGBA(x, y, color.RGBA{
				R: blend(r0, r1, r2, r3), G: blend(g0, g1, g2, g3),
				B: blend(b0, b1, b2, b3), A: blend(a0, a1, a2, a3),
			})
		}
	}
	return dst
}
