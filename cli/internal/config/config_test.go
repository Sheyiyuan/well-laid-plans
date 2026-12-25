package config

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestSaveLoadAndPrecedence(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "wlp", "config.json")
	t.Setenv("WLP_CONFIG", cfgPath)
	t.Setenv("WLP_URL", "")
	t.Setenv("WLP_API_KEY", "")
	t.Setenv("WLP_PROFILE", "")

	initial := &FileConfig{
		ActiveProfile: "work",
		Profiles: map[string]Profile{
			"default": {URL: "http://localhost:18609/", APIKey: "wlp_default_key_1234"},
			"work":    {URL: "https://work.example.com/", APIKey: "wlp_work_key_9999"},
		},
	}
	if err := Save(cfgPath, initial); err != nil {
		t.Fatalf("Save failed: %v", err)
	}

	if runtime.GOOS != "windows" {
		fi, err := os.Stat(cfgPath)
		if err != nil {
			t.Fatalf("Stat failed: %v", err)
		}
		if perm := fi.Mode().Perm(); perm != 0o600 {
			t.Fatalf("expected 0600 perms, got %o", perm)
		}
	}

	// File active profile
	eff, err := Resolve(ResolveOptions{})
	if err != nil {
		t.Fatalf("Resolve failed: %v", err)
	}
	if eff.Profile != "work" || eff.ProfileSource != "file" {
		t.Fatalf("expected profile work (file), got %s (%s)", eff.Profile, eff.ProfileSource)
	}
	if eff.URL != "https://work.example.com" || eff.URLSource != "file" {
		t.Fatalf("expected normalized work URL, got %q (%s)", eff.URL, eff.URLSource)
	}
	if eff.APIKey != "wlp_work_key_9999" || eff.KeySource != "file" {
		t.Fatalf("unexpected key/source: %q (%s)", eff.APIKey, eff.KeySource)
	}

	// Env overrides file
	t.Setenv("WLP_URL", "https://env.example.com/")
	t.Setenv("WLP_API_KEY", "wlp_env_key_5555")
	eff, err = Resolve(ResolveOptions{})
	if err != nil {
		t.Fatalf("Resolve failed: %v", err)
	}
	if eff.URL != "https://env.example.com" || eff.URLSource != "env" {
		t.Fatalf("expected env URL, got %q (%s)", eff.URL, eff.URLSource)
	}
	if eff.APIKey != "wlp_env_key_5555" || eff.KeySource != "env" {
		t.Fatalf("expected env key, got %q (%s)", eff.APIKey, eff.KeySource)
	}

	// Explicit -l/--login (opts.Profile) overrides WLP_URL / WLP_API_KEY env vars
	eff, err = Resolve(ResolveOptions{
		Profile: "default",
	})
	if err != nil {
		t.Fatalf("Resolve with explicit profile failed: %v", err)
	}
	if eff.Profile != "default" || eff.ProfileSource != "flag" {
		t.Fatalf("expected flag profile default, got %s (%s)", eff.Profile, eff.ProfileSource)
	}
	if eff.URL != "http://localhost:18609" || eff.URLSource != "file" {
		t.Fatalf("expected default profile URL to override env, got %q (%s)", eff.URL, eff.URLSource)
	}
	if eff.APIKey != "wlp_default_key_1234" || eff.KeySource != "file" {
		t.Fatalf("expected default profile key to override env, got %q (%s)", eff.APIKey, eff.KeySource)
	}

	// Unknown explicit -l/--login returns ErrProfileNotFound
	if _, err := Resolve(ResolveOptions{Profile: "does-not-exist"}); err == nil {
		t.Fatal("expected error for unknown explicit profile")
	}

	// Flags override env and profile
	eff, err = Resolve(ResolveOptions{
		URL:     "https://flag.example.com/",
		APIKey:  "wlp_flag_key_0000",
		Profile: "default",
	})
	if err != nil {
		t.Fatalf("Resolve failed: %v", err)
	}
	if eff.Profile != "default" || eff.ProfileSource != "flag" {
		t.Fatalf("expected flag profile default, got %s (%s)", eff.Profile, eff.ProfileSource)
	}
	if eff.URL != "https://flag.example.com" || eff.URLSource != "flag" {
		t.Fatalf("expected flag URL, got %q (%s)", eff.URL, eff.URLSource)
	}
	if eff.APIKey != "wlp_flag_key_0000" || eff.KeySource != "flag" {
		t.Fatalf("expected flag key, got %q (%s)", eff.APIKey, eff.KeySource)
	}
}

func TestNormalizeURL(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"   ", ""},
		{"  https://plan.example.com/  ", "https://plan.example.com"},
		{"https://plan.example.com///", "https://plan.example.com"},
		{"https://plan.example.com/mcp", "https://plan.example.com"},
		{"https://plan.example.com/mcp/", "https://plan.example.com"},
		{"https://plan.example.com/MCP///", "https://plan.example.com"},
		{"https://plan.example.com/api", "https://plan.example.com"},
		{"https://plan.example.com/API/", "https://plan.example.com"},
		{"http://127.0.0.1:18609/api/mcp/", "http://127.0.0.1:18609"},
		{"https://plan.example.com/subpath/mcp", "https://plan.example.com/subpath"},
		{"https://plan.example.com/subpath/api/", "https://plan.example.com/subpath"},
		{"https://plan.example.com/myapi", "https://plan.example.com/myapi"},
		{"https://plan.example.com/mcp-v2", "https://plan.example.com/mcp-v2"},
		{"/mcp", "/mcp"},
		{"/api/", "/api"},
		{"http:///mcp", "http:///mcp"},
		{"http:///api", "http:///api"},
	}
	for _, tc := range cases {
		if got := NormalizeURL(tc.in); got != tc.want {
			t.Errorf("NormalizeURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestDeriveInstanceName(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"https://plan.example.com", "plan.example.com"},
		{"https://Plan.Example.COM/mcp/", "plan.example.com"},
		{"https://plan.example.com:443/api", "plan.example.com"},
		{"http://plan.example.com:80/", "plan.example.com"},
		{"http://127.0.0.1:18609", "127.0.0.1:18609"},
		{"http://127.0.0.1:18609/mcp", "127.0.0.1:18609"},
		{"http://localhost:3000/api/", "localhost:3000"},
		{"", DefaultProfile},
	}
	for _, tc := range cases {
		if got := DeriveInstanceName(tc.in); got != tc.want {
			t.Errorf("DeriveInstanceName(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
