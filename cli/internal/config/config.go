package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const DefaultProfile = "default"

// ErrProfileNotFound is returned when an explicitly requested login/profile name does not exist.
var ErrProfileNotFound = errors.New("login not found")

// Profile holds connection settings for a single Well-Laid Plans server.
type Profile struct {
	URL    string `json:"url"`
	APIKey string `json:"apiKey"`
}

// FileConfig is persisted at ~/.config/wlp/config.json with 0600 permissions.
type FileConfig struct {
	ActiveProfile string             `json:"activeProfile"`
	Profiles      map[string]Profile `json:"profiles"`
}

// ResolveOptions carries CLI flag overrides.
type ResolveOptions struct {
	URL     string
	APIKey  string
	Profile string
}

// Effective holds the resolved runtime configuration and provenance metadata.
type Effective struct {
	Profile       string   `json:"profile"`
	ProfileSource string   `json:"profileSource"`
	URL           string   `json:"url"`
	URLSource     string   `json:"urlSource"`
	APIKey        string   `json:"-"`
	HasKey        bool     `json:"hasKey"`
	KeySource     string   `json:"keySource"`
	KeyPreview    string   `json:"keyPreview,omitempty"`
	ConfigPath    string   `json:"configPath"`
	ConfigExists  bool     `json:"configExists"`
	Profiles      []string `json:"profiles"`
}

// ConfigPath returns the path to ~/.config/wlp/config.json (or WLP_CONFIG / XDG_CONFIG_HOME override).
func ConfigPath() (string, error) {
	if custom := strings.TrimSpace(os.Getenv("WLP_CONFIG")); custom != "" {
		return custom, nil
	}
	if xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); xdg != "" {
		return filepath.Join(xdg, "wlp", "config.json"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("cannot determine home directory: %w", err)
	}
	return filepath.Join(home, ".config", "wlp", "config.json"), nil
}

// NormalizeURL trims whitespace, trailing slashes, and accidental /mcp or /api
// suffixes (case-insensitive, only when a valid host precedes the path).
func NormalizeURL(raw string) string {
	s := strings.TrimRight(strings.TrimSpace(raw), "/")
	if s == "" {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme == "" || u.Host == "" || u.RawQuery != "" || u.Fragment != "" {
		return s
	}

	p := strings.TrimRight(u.Path, "/")
	changed := false
	for {
		lower := strings.ToLower(p)
		switch {
		case strings.HasSuffix(lower, "/mcp"):
			p = strings.TrimRight(p[:len(p)-4], "/")
			changed = true
		case strings.HasSuffix(lower, "/api"):
			p = strings.TrimRight(p[:len(p)-4], "/")
			changed = true
		default:
			goto done
		}
	}
done:
	if !changed {
		return s
	}
	u.Path = p
	u.RawPath = ""
	return strings.TrimRight(u.String(), "/")
}

// DeriveInstanceName derives a default login name from a server URL
// (e.g. "https://plan.example.com" -> "plan.example.com",
// "http://127.0.0.1:18609" -> "127.0.0.1:18609").
func DeriveInstanceName(rawURL string) string {
	s := NormalizeURL(rawURL)
	if s == "" {
		return DefaultProfile
	}
	u, err := url.Parse(s)
	if (err != nil || u.Host == "") && !strings.Contains(s, "://") {
		u, err = url.Parse("https://" + s)
	}
	if err != nil || u == nil || strings.TrimSpace(u.Host) == "" {
		return DefaultProfile
	}
	host := strings.ToLower(strings.TrimSpace(u.Host))
	switch strings.ToLower(u.Scheme) {
	case "https":
		host = strings.TrimSuffix(host, ":443")
	case "http":
		host = strings.TrimSuffix(host, ":80")
	}
	if host == "" {
		return DefaultProfile
	}
	return host
}

// Load reads FileConfig from path. If the file does not exist, returns an empty config and exists=false.
func Load(path string) (*FileConfig, bool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return &FileConfig{
				ActiveProfile: "",
				Profiles:      map[string]Profile{},
			}, false, nil
		}
		return nil, false, fmt.Errorf("failed to read config file %s: %w", path, err)
	}

	cfg := &FileConfig{}
	if err := json.Unmarshal(data, cfg); err != nil {
		return nil, true, fmt.Errorf("invalid JSON in config file %s: %w", path, err)
	}
	if cfg.Profiles == nil {
		cfg.Profiles = map[string]Profile{}
	}
	cfg.ActiveProfile = strings.TrimSpace(cfg.ActiveProfile)
	if cfg.ActiveProfile == "" && len(cfg.Profiles) > 0 {
		if _, ok := cfg.Profiles[DefaultProfile]; ok {
			cfg.ActiveProfile = DefaultProfile
		}
	}
	return cfg, true, nil
}

// Save writes FileConfig atomically with 0700 dir and 0600 file permissions.
func Save(path string, cfg *FileConfig) error {
	if cfg.Profiles == nil {
		cfg.Profiles = map[string]Profile{}
	}
	cfg.ActiveProfile = strings.TrimSpace(cfg.ActiveProfile)
	if cfg.ActiveProfile == "" && len(cfg.Profiles) > 0 {
		if _, ok := cfg.Profiles[DefaultProfile]; ok {
			cfg.ActiveProfile = DefaultProfile
		}
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("failed to create config directory %s: %w", dir, err)
	}

	payload, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to encode config: %w", err)
	}
	payload = append(payload, '\n')

	tmpFile, err := os.CreateTemp(dir, ".config-*.tmp")
	if err != nil {
		return fmt.Errorf("failed to create temp config file: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := func() {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
	}
	if err := tmpFile.Chmod(0o600); err != nil {
		cleanupTmp()
		return fmt.Errorf("failed to set permissions on config file: %w", err)
	}
	if _, err := tmpFile.Write(payload); err != nil {
		cleanupTmp()
		return fmt.Errorf("failed to write config file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("failed to close temp config file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("failed to save config file %s: %w", path, err)
	}
	return nil
}

// Resolve computes effective config following precedence:
// --url / --key flags > explicit -l/--login flag > WLP_URL / WLP_API_KEY env > default config profile.
func Resolve(opts ResolveOptions) (*Effective, error) {
	path, err := ConfigPath()
	if err != nil {
		return nil, err
	}
	fileCfg, exists, err := Load(path)
	if err != nil {
		return nil, err
	}

	profiles := make([]string, 0, len(fileCfg.Profiles))
	for name := range fileCfg.Profiles {
		profiles = append(profiles, name)
	}
	sort.Strings(profiles)

	profileName := DefaultProfile
	profileSource := "default"
	if exists && strings.TrimSpace(fileCfg.ActiveProfile) != "" {
		profileName = strings.TrimSpace(fileCfg.ActiveProfile)
		profileSource = "file"
	}
	envProfile := strings.TrimSpace(os.Getenv("WLP_PROFILE"))
	if envProfile != "" {
		profileName = envProfile
		profileSource = "env"
	}
	flagProfile := strings.TrimSpace(opts.Profile)
	if flagProfile != "" {
		profileName = flagProfile
		profileSource = "flag"
	}

	fileProfile, profileFound := fileCfg.Profiles[profileName]
	if flagProfile != "" && !profileFound {
		if len(profiles) == 0 {
			return nil, fmt.Errorf("%w: %q (no logins configured in %s)", ErrProfileNotFound, flagProfile, path)
		}
		return nil, fmt.Errorf("%w: %q (available: %s)", ErrProfileNotFound, flagProfile, strings.Join(profiles, ", "))
	}

	envURL := NormalizeURL(os.Getenv("WLP_URL"))
	envKey := strings.TrimSpace(os.Getenv("WLP_API_KEY"))
	flagURL := NormalizeURL(opts.URL)
	flagKey := strings.TrimSpace(opts.APIKey)

	if flagProfile == "" && envProfile != "" && !profileFound && envURL == "" && flagURL == "" {
		if len(profiles) == 0 {
			return nil, fmt.Errorf("%w: %q from WLP_PROFILE (no logins configured in %s)", ErrProfileNotFound, envProfile, path)
		}
		return nil, fmt.Errorf("%w: %q from WLP_PROFILE (available: %s)", ErrProfileNotFound, envProfile, strings.Join(profiles, ", "))
	}

	effURL := ""
	urlSource := "none"
	if flagProfile != "" {
		// Explicit -l/--login takes precedence over WLP_URL env; only explicit --url overrides it.
		if u := NormalizeURL(fileProfile.URL); u != "" {
			effURL = u
			urlSource = "file"
		}
		if flagURL != "" {
			effURL = flagURL
			urlSource = "flag"
		}
	} else {
		if u := NormalizeURL(fileProfile.URL); u != "" {
			effURL = u
			urlSource = "file"
		}
		if envURL != "" {
			effURL = envURL
			urlSource = "env"
		}
		if flagURL != "" {
			effURL = flagURL
			urlSource = "flag"
		}
	}

	effKey := ""
	keySource := "none"
	if flagProfile != "" {
		// Explicit -l/--login takes precedence over WLP_API_KEY env; only explicit --key overrides it.
		if k := strings.TrimSpace(fileProfile.APIKey); k != "" {
			effKey = k
			keySource = "file"
		}
		if flagKey != "" {
			effKey = flagKey
			keySource = "flag"
		}
	} else {
		if k := strings.TrimSpace(fileProfile.APIKey); k != "" {
			effKey = k
			keySource = "file"
		}
		if envKey != "" {
			effKey = envKey
			keySource = "env"
		}
		if flagKey != "" {
			effKey = flagKey
			keySource = "flag"
		}
	}

	return &Effective{
		Profile:       profileName,
		ProfileSource: profileSource,
		URL:           effURL,
		URLSource:     urlSource,
		APIKey:        effKey,
		HasKey:        effKey != "",
		KeySource:     keySource,
		KeyPreview:    MaskKey(effKey),
		ConfigPath:    path,
		ConfigExists:  exists,
		Profiles:      profiles,
	}, nil
}

// MaskKey returns a safe redacted preview of an API key.
func MaskKey(key string) string {
	key = strings.TrimSpace(key)
	if key == "" {
		return ""
	}
	if len(key) <= 8 {
		return "****"
	}
	return key[:4] + "..." + key[len(key)-4:]
}
