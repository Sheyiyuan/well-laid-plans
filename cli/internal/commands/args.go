package commands

import (
	"fmt"
	"strconv"
	"strings"

	"well-laid-plans/cli/internal/output"
)

// GlobalOptions are accepted anywhere on the command line.
type GlobalOptions struct {
	URL     string
	APIKey  string
	Profile string
	JSON    bool
	Pretty  bool
	DryRun  bool
	Help    bool
}

func (g GlobalOptions) OutputMode() output.Mode {
	if g.Pretty {
		return output.ModePretty
	}
	if g.JSON {
		return output.ModeJSON
	}
	return output.ModeAuto
}

// extractGlobalFlags strips global flags from anywhere in args (up to "--")
// and returns the remaining tokens in order.
func extractGlobalFlags(args []string) (GlobalOptions, []string, *output.CLIError) {
	var opts GlobalOptions
	rest := make([]string, 0, len(args))
	afterDashDash := false

	for i := 0; i < len(args); i++ {
		tok := args[i]
		if afterDashDash {
			rest = append(rest, tok)
			continue
		}
		if tok == "--" {
			afterDashDash = true
			rest = append(rest, tok)
			continue
		}

		// Handle -h / --help
		if tok == "-h" || tok == "--help" {
			opts.Help = true
			continue
		}

		// Handle boolean global flags with optional =true/=false
		if name, val, hasEq := splitFlag(tok); isGlobalBool(name) {
			bVal := true
			if hasEq {
				parsed, err := strconv.ParseBool(val)
				if err != nil {
					return opts, nil, output.UsageError(
						fmt.Sprintf("invalid boolean value %q for %s", val, name),
						"Use true or false, or omit '=value'.",
					)
				}
				bVal = parsed
			}
			switch name {
			case "--json":
				opts.JSON = bVal
			case "--pretty":
				opts.Pretty = bVal
			case "--dry-run":
				opts.DryRun = bVal
			}
			continue
		}

		// Handle value-taking global flags
		if name, val, hasEq := splitFlag(tok); isGlobalValue(name) {
			if !hasEq {
				if i+1 >= len(args) {
					return opts, nil, output.UsageError(
						fmt.Sprintf("flag %s requires a value", name),
						fmt.Sprintf("Example: %s <value>", name),
					)
				}
				i++
				val = args[i]
			}
			switch name {
			case "--url":
				opts.URL = val
			case "--key":
				opts.APIKey = val
			case "--profile", "--login", "-l":
				opts.Profile = val
			}
			continue
		}

		rest = append(rest, tok)
	}

	return opts, rest, nil
}

func isGlobalBool(name string) bool {
	return name == "--json" || name == "--pretty" || name == "--dry-run"
}

func isGlobalValue(name string) bool {
	return name == "--url" || name == "--key" || name == "--profile" || name == "--login" || name == "-l"
}

func splitFlag(tok string) (name, val string, hasEq bool) {
	if !strings.HasPrefix(tok, "-") || tok == "-" {
		return "", "", false
	}
	if idx := strings.IndexByte(tok, '='); idx != -1 {
		return tok[:idx], tok[idx+1:], true
	}
	return tok, "", false
}

// flagDef defines a command-local flag.
type flagDef struct {
	Name   string // canonical name without leading "--", e.g. "bucket"
	Alias  string // optional alias without leading "--", e.g. "tags"
	IsBool bool
}

// parsedFlags holds parsed command-local flags and positional args (supports interspersed flags).
type parsedFlags struct {
	values      map[string][]string
	bools       map[string]bool
	seen        map[string]bool
	positionals []string
}

func parseCommandArgs(args []string, defs []flagDef) (*parsedFlags, *output.CLIError) {
	byName := make(map[string]flagDef, len(defs)*2)
	for _, d := range defs {
		byName["--"+d.Name] = d
		if d.Alias != "" {
			byName["--"+d.Alias] = d
		}
	}

	pf := &parsedFlags{
		values: map[string][]string{},
		bools:  map[string]bool{},
		seen:   map[string]bool{},
	}

	afterDashDash := false
	for i := 0; i < len(args); i++ {
		tok := args[i]
		if afterDashDash {
			pf.positionals = append(pf.positionals, tok)
			continue
		}
		if tok == "--" {
			afterDashDash = true
			continue
		}
		// Bare "-" is a positional value (e.g. stdin marker), not a flag.
		if tok == "-" || !strings.HasPrefix(tok, "-") {
			pf.positionals = append(pf.positionals, tok)
			continue
		}

		name, val, hasEq := splitFlag(tok)
		def, ok := byName[name]
		if !ok {
			return nil, output.UsageError(
				fmt.Sprintf("unknown flag: %s", name),
				"Run with --help or 'wlp schema <command>' to inspect supported flags.",
			)
		}

		pf.seen[def.Name] = true
		if def.IsBool {
			bVal := true
			if hasEq {
				parsed, err := strconv.ParseBool(val)
				if err != nil {
					return nil, output.UsageError(
						fmt.Sprintf("invalid boolean value %q for --%s", val, def.Name),
						"Use true or false.",
					)
				}
				bVal = parsed
			}
			pf.bools[def.Name] = bVal
			continue
		}

		if !hasEq {
			if i+1 >= len(args) {
				return nil, output.UsageError(
					fmt.Sprintf("flag --%s requires a value", def.Name),
					fmt.Sprintf("Provide a value after --%s.", def.Name),
				)
			}
			i++
			val = args[i]
		}
		pf.values[def.Name] = append(pf.values[def.Name], val)
	}

	return pf, nil
}

func (p *parsedFlags) Seen(name string) bool {
	return p.seen[name]
}

func (p *parsedFlags) String(name string) string {
	vals := p.values[name]
	if len(vals) == 0 {
		return ""
	}
	return vals[len(vals)-1]
}

func (p *parsedFlags) Strings(name string) []string {
	return p.values[name]
}

func (p *parsedFlags) Bool(name string) bool {
	return p.bools[name]
}

// CSV splits all occurrences of a repeatable/comma-separated flag, trimming blanks and deduplicating.
func (p *parsedFlags) CSV(name string) []string {
	vals := p.values[name]
	if len(vals) == 0 {
		return nil
	}
	seen := map[string]bool{}
	out := make([]string, 0)
	for _, raw := range vals {
		for _, part := range strings.Split(raw, ",") {
			trimmed := strings.TrimSpace(part)
			if trimmed == "" || seen[trimmed] {
				continue
			}
			seen[trimmed] = true
			out = append(out, trimmed)
		}
	}
	return out
}

func (p *parsedFlags) Int(name string) (int, *output.CLIError) {
	raw := strings.TrimSpace(p.String(name))
	v, err := strconv.Atoi(raw)
	if err != nil {
		return 0, output.UsageError(
			fmt.Sprintf("invalid integer value %q for --%s", raw, name),
			"Provide a whole number.",
		)
	}
	return v, nil
}
