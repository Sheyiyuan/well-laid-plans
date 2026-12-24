package output

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"unicode"
)

const (
	ExitOK    = 0
	ExitUsage = 2
	ExitAuth  = 3
	ExitAPI   = 4
)

// Mode controls how output is rendered.
type Mode int

const (
	ModeAuto Mode = iota
	ModeJSON
	ModePretty
)

// CLIError represents a structured CLI failure with exit code and recovery hint.
type CLIError struct {
	Code    int    `json:"-"`
	Type    string `json:"type"`
	Message string `json:"message"`
	Hint    string `json:"hint,omitempty"`
	Details any    `json:"details,omitempty"`
}

func (e *CLIError) Error() string {
	return e.Message
}

func UsageError(msg, hint string) *CLIError {
	return &CLIError{
		Code:    ExitUsage,
		Type:    "usage_error",
		Message: msg,
		Hint:    hint,
	}
}

func AuthError(msg, hint string) *CLIError {
	return &CLIError{
		Code:    ExitAuth,
		Type:    "auth_error",
		Message: msg,
		Hint:    hint,
	}
}

func APIError(errType, msg, hint string, details any) *CLIError {
	if errType == "" {
		errType = "api_error"
	}
	return &CLIError{
		Code:    ExitAPI,
		Type:    errType,
		Message: msg,
		Hint:    hint,
		Details: details,
	}
}

type successEnvelope struct {
	OK   bool `json:"ok"`
	Data any  `json:"data"`
}

type errorEnvelope struct {
	OK    bool      `json:"ok"`
	Error *CLIError `json:"error"`
}

// Writer formats output as either structured JSON envelopes or clean TTY text.
type Writer struct {
	Out   io.Writer
	Err   io.Writer
	Mode  Mode
	IsTTY bool
}

// NewWriter creates a Writer and auto-detects whether out is a terminal.
func NewWriter(out, errOut io.Writer, mode Mode) *Writer {
	return &Writer{
		Out:   out,
		Err:   errOut,
		Mode:  mode,
		IsTTY: detectTTY(out),
	}
}

func detectTTY(w io.Writer) bool {
	f, ok := w.(*os.File)
	if !ok {
		return false
	}
	fi, err := f.Stat()
	if err != nil {
		return false
	}
	return (fi.Mode() & os.ModeCharDevice) != 0
}

// WantsJSON returns true when structured JSON envelope output should be emitted.
func (w *Writer) WantsJSON() bool {
	switch w.Mode {
	case ModeJSON, ModePretty:
		return true
	default:
		return !w.IsTTY
	}
}

// WriteSuccess emits data as JSON envelope (non-TTY / --json / --pretty) or via humanFn (TTY).
func (w *Writer) WriteSuccess(data any, humanFn func(io.Writer)) {
	if !w.WantsJSON() && humanFn != nil {
		humanFn(w.Out)
		return
	}
	w.writeJSON(w.Out, successEnvelope{OK: true, Data: data})
}

// WriteError emits a structured error envelope (JSON mode) or clean diagnostic text (TTY).
func (w *Writer) WriteError(err *CLIError) {
	if err == nil {
		return
	}
	if w.WantsJSON() {
		w.writeJSON(w.Out, errorEnvelope{OK: false, Error: err})
		return
	}
	fmt.Fprintf(w.Err, "Error [%s]: %s\n", err.Type, err.Message)
	if err.Hint != "" {
		fmt.Fprintf(w.Err, "Hint: %s\n", err.Hint)
	}
}

// WritePrettyJSON writes plain indented JSON directly (useful for TTY schema display).
func (w *Writer) WritePrettyJSON(v any) {
	enc := json.NewEncoder(w.Out)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

func (w *Writer) writeJSON(dst io.Writer, v any) {
	enc := json.NewEncoder(dst)
	enc.SetEscapeHTML(false)
	if w.Mode == ModePretty {
		enc.SetIndent("", "  ")
	}
	_ = enc.Encode(v)
}

// Table renders clean, display-width-aware aligned columns (supports ASCII and CJK without emoji).
type Table struct {
	Headers []string
	Rows    [][]string
}

// Render writes the aligned table to w.
func (t *Table) Render(w io.Writer) {
	if len(t.Headers) == 0 {
		return
	}
	widths := make([]int, len(t.Headers))
	for i, h := range t.Headers {
		widths[i] = DisplayWidth(h)
	}
	for _, row := range t.Rows {
		for i := 0; i < len(t.Headers) && i < len(row); i++ {
			if rw := DisplayWidth(row[i]); rw > widths[i] {
				widths[i] = rw
			}
		}
	}

	writeRow := func(cols []string) {
		var b strings.Builder
		for i := 0; i < len(t.Headers); i++ {
			cell := ""
			if i < len(cols) {
				cell = cols[i]
			}
			b.WriteString(cell)
			if i < len(t.Headers)-1 {
				pad := widths[i] - DisplayWidth(cell) + 2
				if pad < 2 {
					pad = 2
				}
				b.WriteString(strings.Repeat(" ", pad))
			}
		}
		fmt.Fprintln(w, strings.TrimRight(b.String(), " "))
	}

	writeRow(t.Headers)
	sep := make([]string, len(t.Headers))
	for i, width := range widths {
		sep[i] = strings.Repeat("-", width)
	}
	writeRow(sep)
	for _, row := range t.Rows {
		writeRow(row)
	}
}

// Truncate shortens s to fit within maxWidth terminal columns, appending "...".
func Truncate(s string, maxWidth int) string {
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.TrimSpace(s)
	if maxWidth <= 0 || DisplayWidth(s) <= maxWidth {
		return s
	}
	if maxWidth <= 3 {
		return strings.Repeat(".", maxWidth)
	}
	limit := maxWidth - 3
	var b strings.Builder
	cur := 0
	for _, r := range s {
		rw := runeWidth(r)
		if cur+rw > limit {
			break
		}
		b.WriteRune(r)
		cur += rw
	}
	b.WriteString("...")
	return b.String()
}

// DisplayWidth estimates monospace column width for ASCII and East Asian wide characters.
func DisplayWidth(s string) int {
	width := 0
	for _, r := range s {
		width += runeWidth(r)
	}
	return width
}

func runeWidth(r rune) int {
	if r == 0 || unicode.Is(unicode.Mn, r) || unicode.Is(unicode.Me, r) {
		return 0
	}
	if isWideRune(r) {
		return 2
	}
	return 1
}

func isWideRune(r rune) bool {
	return (r >= 0x1100 && r <= 0x115F) ||
		(r >= 0x2E80 && r <= 0x303E) ||
		(r >= 0x3041 && r <= 0x33FF) ||
		(r >= 0x3400 && r <= 0x4DBF) ||
		(r >= 0x4E00 && r <= 0xA4CF) ||
		(r >= 0xAC00 && r <= 0xD7A3) ||
		(r >= 0xF900 && r <= 0xFAFF) ||
		(r >= 0xFE10 && r <= 0xFE6F) ||
		(r >= 0xFF01 && r <= 0xFF60) ||
		(r >= 0xFFE0 && r <= 0xFFE6)
}
