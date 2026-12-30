package imgcomp

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// A 1x1 lossless WebP, including the RIFF padding byte.
const tinyWebP = "RIFF\x1a\x00\x00\x00WEBPVP8L\x0d\x00\x00\x00\x2f\x00\x00\x00\x10\x07\x10\x11\x11\x88\x88\xfe\x07\x00"

func TestDetectImageFormat(t *testing.T) {
	for _, tc := range []struct{ data, kind, ext string }{
		{"\x89PNG\r\n\x1a\n", "image/png", ".png"},
		{"\xff\xd8\xff\xe0", "image/jpeg", ".jpg"},
		{"GIF87a", "image/gif", ".gif"},
		{"GIF89a", "image/gif", ".gif"},
		{tinyWebP, "image/webp", ".webp"},
		{"", "", ""}, {"\xff\xd8", "", ""}, {"GIF09a", "", ""},
		{"\x89PNG\r\n", "", ""}, {"RIFF....WAVE", "", ""}, {"<svg/>", "", ""},
	} {
		kind, ext, ok := DetectImageFormat([]byte(tc.data))
		if kind != tc.kind || ext != tc.ext || ok != (tc.kind != "") {
			t.Errorf("DetectImageFormat(%q) = %q, %q, %t", tc.data, kind, ext, ok)
		}
	}
	for _, skip := range []bool{false, true} {
		if _, err := PrepareImage([]byte("not an image"), "pretend.png", Options{SkipCompress: skip}); err == nil {
			t.Fatal("accepted an invalid image")
		}
	}
}

func testGIF(t *testing.T, frames int) []byte {
	t.Helper()
	anim := &gif.GIF{}
	for i := 0; i < frames; i++ {
		palette := color.Palette{color.Black, color.RGBA{0x2c, 0x2c, byte(i), 255}}
		anim.Image = append(anim.Image, image.NewPaletted(image.Rect(0, 0, 8, 4), palette))
		anim.Delay = append(anim.Delay, 10)
	}
	var buf bytes.Buffer
	if err := gif.EncodeAll(&buf, anim); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func webpChunk(tag, data string) string {
	buf := []byte(tag)
	buf = binary.LittleEndian.AppendUint32(buf, uint32(len(data)))
	buf = append(buf, data...)
	if len(data)%2 != 0 {
		buf = append(buf, 0)
	}
	return string(buf)
}

func riff(chunks string) []byte {
	buf := binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(4+len(chunks)))
	return append(buf, "WEBP"+chunks...)
}

func TestAnimationDetection(t *testing.T) {
	static, animated := testGIF(t, 1), testGIF(t, 2)
	if IsAnimatedGIF(static) || !IsAnimatedGIF(animated) {
		t.Fatal("expected only the two-frame GIF to be animated")
	}
	header := webpChunk("VP8X", strings.Repeat("\x00", 10))
	for _, data := range [][]byte{
		riff(webpChunk("VP8X", "\x02"+strings.Repeat("\x00", 9))),
		riff(header + webpChunk("ANIM", "123456")),
		riff(header + webpChunk("EXIF", "odd") + webpChunk("ANMF", "frame")),
	} {
		if !IsAnimatedWebP(data) {
			t.Errorf("missed animated WebP: %q", data)
		}
	}
	for _, data := range [][]byte{[]byte(tinyWebP), riff(header + webpChunk("VP8 ", "ANIMANMF")), []byte("RIFF....WEBPVP8X\xff\xff\xff\xff")} {
		if IsAnimatedWebP(data) {
			t.Errorf("false positive for %q", data)
		}
	}
	for _, data := range [][]byte{animated, []byte(tinyWebP)} {
		for end := range data {
			// Every truncated header or block must be safe to inspect.
			IsAnimatedGIF(data[:end])
			IsAnimatedWebP(data[:end])
			webpDimensions(data[:end])
		}
	}
}

func TestWebPDimensions(t *testing.T) {
	lossless := binary.LittleEndian.AppendUint32([]byte{0x2f}, 4095|(1023<<14))
	for _, tc := range []struct {
		data []byte
		w, h int
	}{
		{riff(webpChunk("VP8 ", "\x00\x00\x00\x9d\x01\x2a\x00\xd0\x00\x44")), 4096, 1024},
		{riff(webpChunk("VP8L", string(lossless))), 4096, 1024},
		{riff(webpChunk("VP8X", "\x00\x00\x00\x00\xff\x0f\x01\xff\x03\x00")), 69632, 1024},
		{[]byte(tinyWebP), 1, 1},
		{riff(webpChunk("VP8L", "bad")), 0, 0},
		{riff(webpChunk("VP8 ", "1234567890")), 0, 0},
	} {
		if w, h := webpDimensions(tc.data); w != tc.w || h != tc.h {
			t.Errorf("WebP dimensions %dx%d, want %dx%d", w, h, tc.w, tc.h)
		}
	}
}

func testPNG(t *testing.T, w, h int, alpha uint8) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: byte(x), G: byte(y), B: byte(x + y), A: alpha})
		}
	}
	var buf bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.NoCompression}).Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func checkOriginal(t *testing.T, data []byte, opts Options) {
	t.Helper()
	result, err := PrepareImage(data, "test.original", opts)
	if err != nil {
		t.Fatal(err)
	}
	kind, _, _ := DetectImageFormat(data)
	if result.Compressed || result.Encoder != "none" || result.Filename != "test.original" ||
		result.ContentType != kind || result.OriginalBytes != len(data) || result.FinalBytes != len(data) ||
		!bytes.Equal(result.Data, data) {
		t.Errorf("original not preserved: %s, %s, %d -> %d", result.Encoder, result.Filename, result.OriginalBytes, result.FinalBytes)
	}
}

func TestPrepareImagePassThrough(t *testing.T) {
	exe, log := fakeEncoder(t, "success")
	opts := Options{CwebpPath: exe, SkipCompress: true}
	checkOriginal(t, testPNG(t, 64, 64, 255), opts)
	opts.SkipCompress = false
	checkOriginal(t, testGIF(t, 2), opts)
	checkOriginal(t, riff(webpChunk("VP8X", "\x02"+strings.Repeat("\x00", 9))+webpChunk("ANMF", strings.Repeat("x", 151*1024))), opts)
	checkOriginal(t, append([]byte(tinyWebP), make([]byte, 150*1024-len(tinyWebP))...), opts)
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatal("encoder was invoked for a pass-through image")
	}
	opts.CwebpPath = filepath.Join(t.TempDir(), "missing")
	checkOriginal(t, append([]byte(tinyWebP), make([]byte, 150*1024)...), opts)
	checkOriginal(t, testPNG(t, 1, 1, 255), opts)
	checkOriginal(t, testGIF(t, 1), opts)

	// A small file can advertise a very large canvas. Skip the full decode.
	huge := testPNG(t, 1, 1, 255)
	binary.BigEndian.PutUint32(huge[16:], 100000)
	binary.BigEndian.PutUint32(huge[20:], 100000)
	binary.BigEndian.PutUint32(huge[29:], crc32.ChecksumIEEE(huge[12:29]))
	checkOriginal(t, huge, opts)
}

func TestStdlibCompression(t *testing.T) {
	for _, tc := range []struct {
		alpha               byte
		encoder, name, kind string
	}{
		{255, "stdlib-jpeg", "screen.one.jpg", "image/jpeg"},
		{127, "stdlib-png", "screen.one.png", "image/png"},
	} {
		t.Run(tc.encoder, func(t *testing.T) {
			data := testPNG(t, 160, 80, tc.alpha)
			opts := Options{CwebpPath: filepath.Join(t.TempDir(), "missing"), MaxEdge: 64, Quality: 72}
			got, err := PrepareImage(data, "screen.one.PNG", opts)
			if err != nil {
				t.Fatal(err)
			}
			if !got.Compressed || got.Encoder != tc.encoder || got.Filename != tc.name || got.ContentType != tc.kind ||
				got.OriginalBytes != len(data) || got.FinalBytes != len(got.Data) || got.FinalBytes >= len(data) {
				t.Fatalf("unexpected result: %s %s %s %d -> %d", got.Encoder, got.Filename, got.ContentType, got.OriginalBytes, got.FinalBytes)
			}
			decoded, _, err := image.Decode(bytes.NewReader(got.Data))
			if err != nil || decoded.Bounds() != image.Rect(0, 0, 64, 32) {
				t.Fatalf("unexpected resized image or decode error: %v", err)
			}
			if _, _, _, alpha := decoded.At(3, 3).RGBA(); alpha != uint32(tc.alpha)*257 {
				t.Errorf("alpha=%d", alpha)
			}
		})
	}
}

func TestResizeAndJPEGInput(t *testing.T) {
	src := image.NewRGBA(image.Rect(4, 2, 6, 4))
	src.SetRGBA(4, 2, color.RGBA{255, 0, 0, 255})
	src.SetRGBA(5, 2, color.RGBA{0, 255, 0, 255})
	src.SetRGBA(4, 3, color.RGBA{0, 0, 255, 255})
	if got := resizeBilinear(src, 1, 1).RGBAAt(0, 0); got != (color.RGBA{64, 64, 64, 191}) {
		t.Fatalf("bilinear average = %#v", got)
	}
	if w, h := scaledSize(1, 5000, 100); w != 1 || h != 100 {
		t.Fatalf("narrow resize = %dx%d", w, h)
	}
	if w, h := scaledSize(12, 24, 24); w != 0 || h != 0 {
		t.Fatalf("unexpected resize = %dx%d", w, h)
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, 800, 3200)), nil); err != nil {
		t.Fatal(err)
	}
	result, err := PrepareImage(buf.Bytes(), "portrait.jpeg", Options{CwebpPath: filepath.Join(t.TempDir(), "missing")})
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(result.Data))
	if err != nil || cfg.Width != 640 || cfg.Height != 2560 || result.Encoder != "stdlib-jpeg" {
		t.Fatalf("default resize: %v, %v, %s", cfg, err, result.Encoder)
	}
}

// Run the test executable as a stand-in for cwebp so these tests also run
// without a shell or a system libwebp installation.
func TestMain(m *testing.M) {
	if log := os.Getenv("WLP_TEST_CWEBP_LOG"); log != "" && len(os.Args) > 1 && os.Args[1] == "-quiet" {
		args := os.Args[1:]
		if err := os.WriteFile(log, []byte(strings.Join(args, "\n")), 0600); err != nil {
			os.Exit(2)
		}
		data := []byte(tinyWebP)
		switch os.Getenv("WLP_TEST_CWEBP_MODE") {
		case "fail":
			os.Exit(1)
		case "invalid":
			data = []byte("invalid encoder output")
		case "truncated":
			data = data[:len(data)-4]
		case "no-pixels":
			data = riff(webpChunk("VP8X", strings.Repeat("\x00", 10)))
		case "larger":
			data = append(data, make([]byte, 1<<20)...)
		}
		if err := os.WriteFile(args[len(args)-1], data, 0600); err != nil {
			os.Exit(3)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func fakeEncoder(t *testing.T, mode string) (string, string) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(t.TempDir(), "args")
	t.Setenv("WLP_TEST_CWEBP_LOG", log)
	t.Setenv("WLP_TEST_CWEBP_MODE", mode)
	return exe, log
}

func TestCwebp(t *testing.T) {
	for _, tc := range []struct {
		name    string
		data    []byte
		options Options
		flags   string
	}{
		{"png", testPNG(t, 120, 60, 255), Options{MaxEdge: 80, Quality: 77}, "-quiet -q 77 -m 4 -resize 80 40"},
		{"gif", testGIF(t, 1), Options{}, "-quiet -q 85 -m 4"},
		{"webp", riff(webpChunk("VP8X", "\x00\x00\x00\x00\xff\x03\x00\xff\x0f\x00") + webpChunk("VP8 ", strings.Repeat("x", 150*1024))), Options{}, "-quiet -q 85 -m 4 -resize 640 2560"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			exe, log := fakeEncoder(t, "success")
			opts := tc.options
			opts.CwebpPath = exe
			got, err := PrepareImage(tc.data, "photo."+tc.name, opts)
			if err != nil {
				t.Fatal(err)
			}
			if !got.Compressed || got.Encoder != "cwebp" || got.ContentType != "image/webp" || got.Filename != "photo.webp" ||
				got.FinalBytes != len(tinyWebP) || got.OriginalBytes != len(tc.data) || string(got.Data) != tinyWebP {
				t.Fatalf("unexpected cwebp result: %s %s %d -> %d", got.Encoder, got.Filename, got.OriginalBytes, got.FinalBytes)
			}
			raw, err := os.ReadFile(log)
			args := strings.Split(string(raw), "\n")
			n := len(args)
			if err != nil || n < 3 || strings.Join(args[:n-3], " ") != tc.flags || args[n-2] != "-o" {
				t.Fatalf("unexpected cwebp invocation: %v (%v)", args, err)
			}
			for _, file := range []string{args[n-3], args[n-1]} {
				if _, err := os.Stat(file); !os.IsNotExist(err) {
					t.Errorf("temporary file remains: %s", file)
				}
			}
		})
	}
}

func TestCwebpFallbackAndSizeGuard(t *testing.T) {
	data := testPNG(t, 80, 80, 255)
	for _, mode := range []string{"fail", "invalid", "truncated", "no-pixels", "larger"} {
		t.Run(mode, func(t *testing.T) {
			exe, _ := fakeEncoder(t, mode)
			opts := Options{CwebpPath: exe}
			if mode == "larger" {
				checkOriginal(t, data, opts)
				return
			}
			got, err := PrepareImage(data, "screen.png", opts)
			if err != nil || got.Encoder != "stdlib-jpeg" {
				t.Fatalf("expected JPEG fallback after %s: %v", mode, err)
			}
		})
	}
}

func TestFindCwebp(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	if path := FindCwebp(); path != "" {
		t.Fatalf("unexpected cwebp at %q", path)
	}
	path := filepath.Join(dir, "cwebp")
	if runtime.GOOS == "windows" {
		path += ".exe"
	}
	if err := os.WriteFile(path, nil, 0755); err != nil {
		t.Fatal(err)
	}
	if got := FindCwebp(); got != path {
		t.Fatalf("FindCwebp() = %q, want %q", got, path)
	}
}
