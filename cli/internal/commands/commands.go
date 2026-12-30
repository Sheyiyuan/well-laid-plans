package commands

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"well-laid-plans/cli/internal/client"
	"well-laid-plans/cli/internal/config"
	"well-laid-plans/cli/internal/imgcomp"
	"well-laid-plans/cli/internal/output"
	"well-laid-plans/cli/internal/schema"
)

// Build metadata injected via -ldflags.
var (
	Version   = "0.2.0"
	Commit    = "dev"
	BuildDate = "unknown"
)

// App encapsulates CLI I/O streams for execution and testing.
type App struct {
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
}

// NewApp creates a production App bound to OS stdio.
func NewApp() *App {
	return &App{
		Stdin:  os.Stdin,
		Stdout: os.Stdout,
		Stderr: os.Stderr,
	}
}

// Execute runs the CLI with args (excluding argv[0]) and returns an exit code.
func Execute(args []string) int {
	return NewApp().Run(args)
}

// Run executes the CLI command and returns a structured exit code (0, 2, 3, or 4).
func (a *App) Run(args []string) int {
	opts, rest, gErr := extractGlobalFlags(args)
	w := output.NewWriter(a.Stdout, a.Stderr, opts.OutputMode())

	if gErr != nil {
		w.WriteError(gErr)
		return gErr.Code
	}

	if len(rest) == 0 {
		printRootHelp(a.Stdout)
		return output.ExitOK
	}

	if rest[0] == "help" {
		if len(rest) > 1 {
			printHelpForTokens(a.Stdout, rest[1:])
		} else {
			printRootHelp(a.Stdout)
		}
		return output.ExitOK
	}

	if opts.Help {
		printHelpForTokens(a.Stdout, rest)
		return output.ExitOK
	}

	var cliErr *output.CLIError
	switch rest[0] {
	case "login", "logins":
		cliErr = a.runLogin(w, opts, rest[1:])
	case "config":
		cliErr = a.runConfig(w, opts, rest[1:])
	case "digest":
		cliErr = a.runDigest(w, opts, rest[1:])
	case "project":
		cliErr = a.runProject(w, opts, rest[1:])
	case "task":
		cliErr = a.runTask(w, opts, rest[1:])
	case "attachment", "attachments":
		cliErr = a.runAttachment(w, opts, rest[1:])
	case "api":
		cliErr = a.runAPI(w, opts, rest[1:])
	case "schema":
		cliErr = a.runSchema(w, opts, rest[1:])
	case "version":
		cliErr = a.runVersion(w, opts)
	default:
		cliErr = output.UsageError(
			fmt.Sprintf("unknown command: %s", rest[0]),
			"Run 'wlp --help' or 'wlp schema' to see available commands.",
		)
	}

	if cliErr != nil {
		w.WriteError(cliErr)
		return cliErr.Code
	}
	return output.ExitOK
}

// --- Help ---

func printRootHelp(out io.Writer) {
	fmt.Fprint(out, `wlp - Agent-Native CLI for Well-Laid Plans

AGENT QUICKSTART
  Style:       wlp <resource> <action> [args] [flags]
  Risk levels: [read] safe query   |   [write] mutates server or local config
               Permanent delete is intentionally absent (web UI only).
  Preview:     Add --dry-run to any API command to inspect method/url/query/body
               without sending a request (Authorization header is redacted).
  Output:      Non-TTY stdout auto-emits compact JSON envelope:
                 {"ok":true,"data":...}  or  {"ok":false,"error":{"type","message","hint"}}
               Use --json (compact) or --pretty (indented) to force JSON on a TTY.
  Exit codes:  0 ok | 2 usage/argument error | 3 unconfigured or 401/403 | 4 API/network error
  Introspect:  wlp schema                list all commands with risk level
               wlp schema <command>      structured JSON schema, enums, examples (e.g. task.add)
  Escape hatch:wlp api <METHOD> <PATH>   raw REST call (GET/POST/PATCH/PUT; DELETE blocked)

COMMANDS
  Logins (multi-instance, alias: logins):
    wlp login add --url <url> --key <key> [--name <n>] [--default] [--no-verify] [write] Verify & save instance
    wlp login list                                                 [read]  List saved logins (alias: ls)
    wlp login default <name>                                       [write] Switch default login (alias: use)
    wlp login delete <name>                                        [write] Remove local login (alias: rm)
    wlp login status                                               [read]  Show active login & status

  Configuration (compat aliases):
    wlp config init --url <url> --key <key> [--profile default] [--no-verify] [write] Verify & save profile
    wlp config status                                            [read]  Show active config & status
    wlp config use <profile>                                     [write] Switch default profile

  Overview & Projects:
    wlp digest [--project] [--tag] [--type] [--epic] [--q]       [read]  Board counts & next task
    wlp project list                                             [read]  List all projects
    wlp project add --name <n> [--prefix] [--color]              [write] Create a project

  Tasks:
    wlp task list [filters...] [--codes <csv>] [--full] [--include-detail] [read] Query tasks (compact by default)
      Filters include --unblocked, --archived <mode>, --limit N and --offset N.
    wlp task get <code1> [code2 ...]                                     [read]  Details, notes and attachments (spaces or commas)
    wlp task add --title <t> [fields...] [--detail <md|->]               [write] Create task
    wlp task edit <code> [fields...] [--detail <md|->] [--note <text|->] [write] Partial update
    wlp task move <code> --bucket <b> [--next <text>] [--note <text|->]  [write] Move bucket
      Both edit and move accept --add-tag, --rm-tag, --add-depends, --rm-depends,
      --add-ref, --rm-ref and --expected-updated-at <iso>.
    wlp task note <code> <content|->                                     [write] Append progress note
    wlp task attach <code> <file> [--note <text|->] [--filename <name>] [--original]
                                                                         [write] Upload a task image
    wlp task archive <code>                                              [write] Archive (cancel if open)
    wlp task restore <code>                                              [write] Restore archived task

  Attachments (alias: attachments):
    wlp attachment list <code>                                   [read]  List task images
    wlp attachment download <id> [-o <path> | --out <path>]      [read]  Save an image locally

  Utilities:
    wlp api <METHOD> <PATH> [--params k=v] [--data <json|->]     [write] Raw API escape hatch
    wlp schema [command]                                         [read]  Command & parameter schema
    wlp version                                                  [read]  CLI build version

GLOBAL FLAGS (accepted anywhere on the command line)
  -l, --login <name> Target saved login instance for this command (alias: --profile)
  --url <url>        Server base URL (overrides WLP_URL and config file; strips /mcp or /api)
  --key <api_key>    Bearer API key (overrides WLP_API_KEY and config file)
  --profile <name>   Alias for -l/--login (overrides WLP_PROFILE and activeProfile)
  --json             Force compact JSON envelope output
  --pretty           Force indented JSON envelope output
  --dry-run          Preview HTTP request without sending
  -h, --help         Show help for wlp or a subcommand
`)
}

func printHelpForTokens(out io.Writer, tokens []string) {
	if len(tokens) >= 2 {
		if _, ok := schema.Lookup(tokens[0] + "." + tokens[1]); ok {
			printCommandHelp(out, tokens[0]+"."+tokens[1])
			return
		}
	}
	if len(tokens) >= 1 {
		if _, ok := schema.Lookup(tokens[0]); ok {
			printCommandHelp(out, tokens[0])
			return
		}
		// Resource group help
		group := tokens[0]
		if group == "logins" || group == "attachments" {
			group = strings.TrimSuffix(group, "s")
		}
		prefix := group + "."
		var matched []schema.CommandSummary
		for _, item := range schema.List() {
			if strings.HasPrefix(item.Command, prefix) {
				matched = append(matched, item)
			}
		}
		if len(matched) > 0 {
			fmt.Fprintf(out, "wlp %s subcommands:\n\n", group)
			renderSchemaList(out, matched)
			fmt.Fprintf(out, "\nRun 'wlp schema <command>' or 'wlp %s <subcommand> --help' for details.\n", group)
			return
		}
	}
	printRootHelp(out)
}

func printCommandHelp(out io.Writer, key string) {
	spec, ok := schema.Lookup(key)
	if !ok {
		printRootHelp(out)
		return
	}
	fmt.Fprintf(out, "%s  [%s]\n", spec.CLI, spec.Risk)
	fmt.Fprintf(out, "  %s\n", spec.Summary)
	if spec.Endpoint != "" {
		fmt.Fprintf(out, "  Endpoint: %s\n", spec.Endpoint)
	}
	if len(spec.Params) > 0 {
		fmt.Fprintln(out, "\nParameters:")
		for _, p := range spec.Params {
			label := p.Flag
			if p.Positional {
				label = "<" + p.Name + ">"
			}
			req := ""
			if p.Required {
				req = " (required)"
			}
			enum := ""
			if len(p.Enum) > 0 {
				enum = " [" + strings.Join(p.Enum, "|") + "]"
			}
			fmt.Fprintf(out, "  %-18s %s%s%s\n", label, p.Description, enum, req)
		}
	}
	if len(spec.Examples) > 0 {
		fmt.Fprintln(out, "\nExamples:")
		for _, ex := range spec.Examples {
			fmt.Fprintf(out, "  %s\n", ex)
		}
	}
}

// --- Client Resolution ---

func rejectDryRun(opts GlobalOptions, command string) *output.CLIError {
	if !opts.DryRun {
		return nil
	}
	return output.UsageError(
		fmt.Sprintf("--dry-run is not supported for '%s'", command),
		"This command operates locally and does not preview HTTP requests. Remove --dry-run to execute.",
	)
}

func resolveClient(opts GlobalOptions) (*client.Client, *config.Effective, *output.CLIError) {
	eff, err := config.Resolve(config.ResolveOptions{
		URL:     opts.URL,
		APIKey:  opts.APIKey,
		Profile: opts.Profile,
	})
	if err != nil {
		if errors.Is(err, config.ErrProfileNotFound) {
			return nil, nil, output.UsageError(
				err.Error(),
				"Run 'wlp login list' to inspect saved logins or add one with 'wlp login add'.",
			)
		}
		return nil, nil, output.AuthError(
			fmt.Sprintf("failed to load configuration: %v", err),
			"Check ~/.config/wlp/config.json or pass --url and --key.",
		)
	}
	if eff.URL == "" {
		return nil, eff, output.AuthError(
			"Well-Laid Plans server URL is not configured",
			"Run 'wlp login add --url <url> --key <api_key>' or set WLP_URL and WLP_API_KEY.",
		)
	}
	return client.New(eff.URL, eff.APIKey, "wlp-cli/"+Version), eff, nil
}

// --- login (multi-instance) ---

type loginEntry struct {
	Name       string `json:"name"`
	URL        string `json:"url"`
	KeyPreview string `json:"keyPreview"`
	Default    bool   `json:"default"`
}

func (a *App) runLogin(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if len(args) == 0 {
		return output.UsageError(
			"missing login subcommand",
			"Use one of: wlp login add | list | default <name> | delete <name> | status",
		)
	}
	switch args[0] {
	case "add":
		return a.runLoginAdd(w, opts, args[1:])
	case "list", "ls":
		return a.runLoginList(w, opts, args[1:])
	case "default", "use":
		return a.runLoginDefault(w, opts, args[1:])
	case "delete", "rm":
		return a.runLoginDelete(w, opts, args[1:])
	case "status":
		return a.runConfigStatus(w, opts, args[1:])
	default:
		return output.UsageError(
			fmt.Sprintf("unknown login subcommand: %s", args[0]),
			"Use one of: wlp login add | list | default <name> | delete <name> | status",
		)
	}
}

func (a *App) runLoginAdd(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, []flagDef{
		{Name: "name"},
		{Name: "default", IsBool: true},
		{Name: "no-verify", IsBool: true},
	})
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(
			fmt.Sprintf("unexpected argument: %s", pf.positionals[0]),
			"Usage: wlp login add --url <url> --key <api_key> [--name <name>] [--default] [--no-verify]",
		)
	}

	rawURL := config.NormalizeURL(opts.URL)
	if rawURL == "" {
		return output.UsageError(
			"--url is required",
			"Usage: wlp login add --url <url> --key <api_key> [--name <name>] [--default] [--no-verify]",
		)
	}
	parsedURL, uErr := url.Parse(rawURL)
	if uErr != nil || (parsedURL.Scheme != "http" && parsedURL.Scheme != "https") || parsedURL.Host == "" {
		return output.UsageError(
			fmt.Sprintf("invalid --url %q", rawURL),
			"Provide a full http:// or https:// base URL.",
		)
	}
	apiKey := strings.TrimSpace(opts.APIKey)
	if apiKey == "" {
		return output.UsageError(
			"--key is required",
			"Usage: wlp login add --url <url> --key <api_key> [--name <name>] [--default] [--no-verify]",
		)
	}

	name := strings.TrimSpace(pf.String("name"))
	if name == "" {
		name = strings.TrimSpace(opts.Profile)
	}
	if name == "" {
		name = config.DeriveInstanceName(rawURL)
	}

	cfgPath, pErr := config.ConfigPath()
	if pErr != nil {
		return output.APIError("config_error", pErr.Error(), "", nil)
	}
	fileCfg, exists, lErr := config.Load(cfgPath)
	if lErr != nil {
		return output.APIError("config_error", lErr.Error(), "", nil)
	}

	shouldSetDefault := pf.Bool("default") || !exists || len(fileCfg.Profiles) == 0 || strings.TrimSpace(fileCfg.ActiveProfile) == ""
	isDefault := shouldSetDefault || fileCfg.ActiveProfile == name
	noVerify := pf.Bool("no-verify")

	c := client.New(rawURL, apiKey, "wlp-cli/"+Version)
	if opts.DryRun {
		dr := map[string]any{
			"dryRun":     true,
			"configPath": cfgPath,
			"name":       name,
			"url":        rawURL,
			"keyPreview": config.MaskKey(apiKey),
			"default":    isDefault,
			"noVerify":   noVerify,
		}
		if !noVerify {
			dr["check"] = c.BuildDryRun("GET", "/api/auth/status", nil, nil)
		}
		w.WriteSuccess(dr, func(out io.Writer) {
			w.WritePrettyJSON(dr)
		})
		return nil
	}

	var check *connectivityCheck
	if !noVerify {
		p := probeServer(c, false)
		if !p.Reachable {
			return output.APIError(
				"network_error",
				fmt.Sprintf("failed to connect to %s: %s", rawURL, p.Error),
				"Verify the server URL is reachable, or pass --no-verify to save offline.",
				nil,
			)
		}
		if !p.Authenticated && !p.AuthDisabled {
			return output.AuthError(
				"API key was rejected by server",
				"Verify the API key in the web UI, or pass --no-verify to save without verification.",
			)
		}
		check = &p
	}

	fileCfg.Profiles[name] = config.Profile{
		URL:    rawURL,
		APIKey: apiKey,
	}
	if shouldSetDefault {
		fileCfg.ActiveProfile = name
	}
	if sErr := config.Save(cfgPath, fileCfg); sErr != nil {
		return output.APIError("config_error", sErr.Error(), "", nil)
	}

	active := fileCfg.ActiveProfile
	res := map[string]any{
		"saved":      true,
		"verified":   !noVerify,
		"name":       name,
		"default":    active == name,
		"active":     active,
		"configPath": cfgPath,
		"url":        rawURL,
		"keyPreview": config.MaskKey(apiKey),
	}
	if check != nil {
		res["connectivity"] = *check
	}
	w.WriteSuccess(res, func(out io.Writer) {
		if active == name {
			fmt.Fprintf(out, "Saved login %q to %s (default)\n", name, cfgPath)
		} else {
			fmt.Fprintf(out, "Saved login %q to %s (default remains %q)\n", name, cfgPath, active)
		}
		fmt.Fprintf(out, "URL:          %s\n", rawURL)
		fmt.Fprintf(out, "Key:          %s\n", config.MaskKey(apiKey))
		if check == nil {
			fmt.Fprintln(out, "Connectivity: skipped (--no-verify)")
			return
		}
		authStr := "authenticated"
		if check.AuthDisabled && !check.Authenticated {
			authStr = "auth disabled"
		} else if check.AuthMethod != "" {
			authStr += " (" + check.AuthMethod + ")"
		}
		fmt.Fprintf(out, "Connectivity: reachable, %s\n", authStr)
	})
	return nil
}

func (a *App) runLoginList(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if err := rejectDryRun(opts, "login list"); err != nil {
		return err
	}
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(
			fmt.Sprintf("unexpected argument: %s", pf.positionals[0]),
			"Usage: wlp login list",
		)
	}

	cfgPath, pErr := config.ConfigPath()
	if pErr != nil {
		return output.APIError("config_error", pErr.Error(), "", nil)
	}
	fileCfg, exists, lErr := config.Load(cfgPath)
	if lErr != nil {
		return output.APIError("config_error", lErr.Error(), "", nil)
	}

	active := ""
	if exists && len(fileCfg.Profiles) > 0 {
		active = strings.TrimSpace(fileCfg.ActiveProfile)
	}

	names := make([]string, 0, len(fileCfg.Profiles))
	for name := range fileCfg.Profiles {
		names = append(names, name)
	}
	slices.Sort(names)

	entries := make([]loginEntry, 0, len(names))
	for _, name := range names {
		p := fileCfg.Profiles[name]
		entries = append(entries, loginEntry{
			Name:       name,
			URL:        config.NormalizeURL(p.URL),
			KeyPreview: config.MaskKey(p.APIKey),
			Default:    active != "" && name == active,
		})
	}

	res := map[string]any{
		"active":     active,
		"configPath": cfgPath,
		"logins":     entries,
	}
	w.WriteSuccess(res, func(out io.Writer) {
		renderLoginList(out, entries)
	})
	return nil
}

func (a *App) runLoginDefault(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if err := rejectDryRun(opts, "login default"); err != nil {
		return err
	}
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) != 1 {
		return output.UsageError(
			"login name is required",
			"Usage: wlp login default <name>",
		)
	}
	target := strings.TrimSpace(pf.positionals[0])
	cfgPath, pErr := config.ConfigPath()
	if pErr != nil {
		return output.APIError("config_error", pErr.Error(), "", nil)
	}
	fileCfg, exists, lErr := config.Load(cfgPath)
	if lErr != nil {
		return output.APIError("config_error", lErr.Error(), "", nil)
	}
	if !exists || len(fileCfg.Profiles) == 0 {
		return output.AuthError(
			"no logins configured yet",
			"Run 'wlp login add --url <url> --key <api_key>' first.",
		)
	}
	if _, ok := fileCfg.Profiles[target]; !ok {
		names := make([]string, 0, len(fileCfg.Profiles))
		for k := range fileCfg.Profiles {
			names = append(names, k)
		}
		slices.Sort(names)
		return output.UsageError(
			fmt.Sprintf("login %q not found", target),
			fmt.Sprintf("Available logins: %s", strings.Join(names, ", ")),
		)
	}

	fileCfg.ActiveProfile = target
	if sErr := config.Save(cfgPath, fileCfg); sErr != nil {
		return output.APIError("config_error", sErr.Error(), "", nil)
	}

	normURL := config.NormalizeURL(fileCfg.Profiles[target].URL)
	res := map[string]any{
		"active":        target,
		"activeProfile": target,
		"url":           normURL,
		"configPath":    cfgPath,
	}
	w.WriteSuccess(res, func(out io.Writer) {
		fmt.Fprintf(out, "Default login set to %q (%s)\n", target, normURL)
	})
	return nil
}

func (a *App) runLoginDelete(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if err := rejectDryRun(opts, "login delete"); err != nil {
		return err
	}
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) != 1 {
		return output.UsageError(
			"login name is required",
			"Usage: wlp login delete <name>",
		)
	}
	target := strings.TrimSpace(pf.positionals[0])
	cfgPath, pErr := config.ConfigPath()
	if pErr != nil {
		return output.APIError("config_error", pErr.Error(), "", nil)
	}
	fileCfg, exists, lErr := config.Load(cfgPath)
	if lErr != nil {
		return output.APIError("config_error", lErr.Error(), "", nil)
	}
	if !exists || len(fileCfg.Profiles) == 0 {
		return output.AuthError(
			"no logins configured yet",
			"Run 'wlp login add --url <url> --key <api_key>' first.",
		)
	}
	if _, ok := fileCfg.Profiles[target]; !ok {
		names := make([]string, 0, len(fileCfg.Profiles))
		for k := range fileCfg.Profiles {
			names = append(names, k)
		}
		slices.Sort(names)
		return output.UsageError(
			fmt.Sprintf("login %q not found", target),
			fmt.Sprintf("Available logins: %s", strings.Join(names, ", ")),
		)
	}

	wasDefault := fileCfg.ActiveProfile == target
	delete(fileCfg.Profiles, target)

	remaining := make([]string, 0, len(fileCfg.Profiles))
	for k := range fileCfg.Profiles {
		remaining = append(remaining, k)
	}
	slices.Sort(remaining)

	if wasDefault {
		if len(remaining) > 0 {
			fileCfg.ActiveProfile = remaining[0]
		} else {
			fileCfg.ActiveProfile = ""
		}
	} else if fileCfg.ActiveProfile != "" {
		if _, ok := fileCfg.Profiles[fileCfg.ActiveProfile]; !ok {
			if len(remaining) > 0 {
				fileCfg.ActiveProfile = remaining[0]
			} else {
				fileCfg.ActiveProfile = ""
			}
		}
	}

	if sErr := config.Save(cfgPath, fileCfg); sErr != nil {
		return output.APIError("config_error", sErr.Error(), "", nil)
	}

	res := map[string]any{
		"deleted":    target,
		"wasDefault": wasDefault,
		"active":     fileCfg.ActiveProfile,
		"remaining":  remaining,
		"configPath": cfgPath,
	}
	w.WriteSuccess(res, func(out io.Writer) {
		fmt.Fprintf(out, "Deleted login %q from %s\n", target, cfgPath)
		if wasDefault {
			if fileCfg.ActiveProfile != "" {
				fmt.Fprintf(out, "Default login switched to %q\n", fileCfg.ActiveProfile)
			} else {
				fmt.Fprintln(out, "Default login cleared (no logins remaining).")
			}
		}
	})
	return nil
}

// --- config ---

func (a *App) runConfig(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if len(args) == 0 {
		return output.UsageError(
			"missing config subcommand",
			"Use one of: wlp config init | status | use <profile>",
		)
	}
	switch args[0] {
	case "init":
		return a.runConfigInit(w, opts, args[1:])
	case "status":
		return a.runConfigStatus(w, opts, args[1:])
	case "use":
		return a.runConfigUse(w, opts, args[1:])
	default:
		return output.UsageError(
			fmt.Sprintf("unknown config subcommand: %s", args[0]),
			"Use one of: wlp config init | status | use <profile>",
		)
	}
}

type connectivityCheck struct {
	Reachable     bool   `json:"reachable"`
	Runtime       string `json:"runtime,omitempty"`
	SetupRequired bool   `json:"setupRequired,omitempty"`
	Authenticated bool   `json:"authenticated"`
	AuthDisabled  bool   `json:"authDisabled,omitempty"`
	Username      string `json:"username,omitempty"`
	AuthMethod    string `json:"authMethod,omitempty"`
	Error         string `json:"error,omitempty"`
}

func (a *App) runConfigInit(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, []flagDef{
		{Name: "no-verify", IsBool: true},
	})
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(
			fmt.Sprintf("unexpected argument: %s", pf.positionals[0]),
			"Usage: wlp config init --url <url> --key <api_key> [--profile default] [--no-verify]",
		)
	}

	rawURL := config.NormalizeURL(opts.URL)
	if rawURL == "" {
		return output.UsageError(
			"--url is required",
			"Usage: wlp config init --url <url> --key <api_key> [--profile default] [--no-verify]",
		)
	}
	parsedURL, uErr := url.Parse(rawURL)
	if uErr != nil || (parsedURL.Scheme != "http" && parsedURL.Scheme != "https") || parsedURL.Host == "" {
		return output.UsageError(
			fmt.Sprintf("invalid --url %q", rawURL),
			"Provide a full http:// or https:// base URL.",
		)
	}
	apiKey := strings.TrimSpace(opts.APIKey)
	if apiKey == "" {
		return output.UsageError(
			"--key is required",
			"Usage: wlp config init --url <url> --key <api_key> [--profile default] [--no-verify]",
		)
	}

	profile := strings.TrimSpace(opts.Profile)
	if profile == "" {
		profile = config.DefaultProfile
	}

	cfgPath, pErr := config.ConfigPath()
	if pErr != nil {
		return output.APIError("config_error", pErr.Error(), "", nil)
	}

	noVerify := pf.Bool("no-verify")
	c := client.New(rawURL, apiKey, "wlp-cli/"+Version)
	if opts.DryRun {
		dr := map[string]any{
			"dryRun":     true,
			"configPath": cfgPath,
			"profile":    profile,
			"url":        rawURL,
			"keyPreview": config.MaskKey(apiKey),
			"noVerify":   noVerify,
		}
		if !noVerify {
			dr["check"] = c.BuildDryRun("GET", "/api/auth/status", nil, nil)
		}
		w.WriteSuccess(dr, func(out io.Writer) {
			w.WritePrettyJSON(dr)
		})
		return nil
	}

	var check *connectivityCheck
	if !noVerify {
		p := probeServer(c, false)
		if !p.Reachable {
			return output.APIError(
				"network_error",
				fmt.Sprintf("failed to connect to %s: %s", rawURL, p.Error),
				"Verify the server URL is reachable, or pass --no-verify to save offline.",
				nil,
			)
		}
		if !p.Authenticated && !p.AuthDisabled {
			return output.AuthError(
				"API key was rejected by server",
				"Verify the API key in the web UI, or pass --no-verify to save without verification.",
			)
		}
		check = &p
	}

	fileCfg, _, lErr := config.Load(cfgPath)
	if lErr != nil {
		return output.APIError("config_error", lErr.Error(), "", nil)
	}
	fileCfg.Profiles[profile] = config.Profile{
		URL:    rawURL,
		APIKey: apiKey,
	}
	fileCfg.ActiveProfile = profile
	if sErr := config.Save(cfgPath, fileCfg); sErr != nil {
		return output.APIError("config_error", sErr.Error(), "", nil)
	}

	res := map[string]any{
		"saved":      true,
		"verified":   !noVerify,
		"profile":    profile,
		"configPath": cfgPath,
		"url":        rawURL,
		"keyPreview": config.MaskKey(apiKey),
	}
	if check != nil {
		res["connectivity"] = *check
	}
	w.WriteSuccess(res, func(out io.Writer) {
		fmt.Fprintf(out, "Saved profile %q to %s\n", profile, cfgPath)
		fmt.Fprintf(out, "URL:          %s\n", rawURL)
		if check == nil {
			fmt.Fprintln(out, "Connectivity: skipped (--no-verify)")
			return
		}
		authStr := "authenticated"
		if check.AuthDisabled && !check.Authenticated {
			authStr = "auth disabled"
		} else if check.AuthMethod != "" {
			authStr += " (" + check.AuthMethod + ")"
		}
		fmt.Fprintf(out, "Connectivity: reachable, %s\n", authStr)
	})
	return nil
}

func (a *App) runConfigStatus(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(
			fmt.Sprintf("unexpected argument: %s", pf.positionals[0]),
			"Usage: wlp login status",
		)
	}

	eff, rErr := config.Resolve(config.ResolveOptions{
		URL:     opts.URL,
		APIKey:  opts.APIKey,
		Profile: opts.Profile,
	})
	if rErr != nil {
		if errors.Is(rErr, config.ErrProfileNotFound) {
			return output.UsageError(rErr.Error(), "Run 'wlp login list' to inspect saved logins.")
		}
		return output.AuthError(rErr.Error(), "Inspect ~/.config/wlp/config.json.")
	}

	configured := eff.URL != ""
	if opts.DryRun {
		dr := map[string]any{
			"dryRun":     true,
			"configured": configured,
			"config":     eff,
		}
		if configured {
			c := client.New(eff.URL, eff.APIKey, "wlp-cli/"+Version)
			dr["requests"] = []client.DryRunRequest{
				c.BuildDryRun("GET", "/api/health", nil, nil),
				c.BuildDryRun("GET", "/api/auth/status", nil, nil),
			}
		}
		w.WriteSuccess(dr, func(out io.Writer) {
			w.WritePrettyJSON(dr)
		})
		return nil
	}

	res := map[string]any{
		"configured": configured,
		"config":     eff,
	}
	var check *connectivityCheck
	if configured {
		c := client.New(eff.URL, eff.APIKey, "wlp-cli/"+Version)
		p := probeServer(c, true)
		check = &p
		res["connectivity"] = p
	} else {
		res["hint"] = "Run 'wlp login add --url <url> --key <api_key>' or set WLP_URL and WLP_API_KEY."
	}

	w.WriteSuccess(res, func(out io.Writer) {
		fmt.Fprintf(out, "Profile:      %s (source: %s)\n", eff.Profile, eff.ProfileSource)
		fmt.Fprintf(out, "Config file:  %s (exists: %t)\n", eff.ConfigPath, eff.ConfigExists)
		if eff.URL != "" {
			fmt.Fprintf(out, "URL:          %s (source: %s)\n", eff.URL, eff.URLSource)
		} else {
			fmt.Fprintln(out, "URL:          (not configured)")
		}
		if eff.HasKey {
			fmt.Fprintf(out, "API Key:      %s (source: %s)\n", eff.KeyPreview, eff.KeySource)
		} else {
			fmt.Fprintln(out, "API Key:      (not set)")
		}
		if len(eff.Profiles) > 0 {
			fmt.Fprintf(out, "Profiles:     %s\n", strings.Join(eff.Profiles, ", "))
		}
		if check == nil {
			fmt.Fprintln(out, "Connectivity: not configured (run 'wlp login add --url <url> --key <key>')")
			return
		}
		if check.Reachable {
			authStr := "unauthenticated"
			if check.Authenticated {
				authStr = "authenticated"
				if check.AuthMethod != "" {
					authStr += " (" + check.AuthMethod + ")"
				}
			}
			rt := ""
			if check.Runtime != "" {
				rt = ", runtime=" + check.Runtime
			}
			fmt.Fprintf(out, "Connectivity: reachable%s, %s\n", rt, authStr)
		} else {
			fmt.Fprintf(out, "Connectivity: unreachable (%s)\n", check.Error)
		}
	})
	return nil
}

func (a *App) runConfigUse(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if err := rejectDryRun(opts, "config use"); err != nil {
		return err
	}
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) != 1 {
		return output.UsageError(
			"profile name is required",
			"Usage: wlp config use <profile>",
		)
	}
	target := strings.TrimSpace(pf.positionals[0])
	cfgPath, pErr := config.ConfigPath()
	if pErr != nil {
		return output.APIError("config_error", pErr.Error(), "", nil)
	}
	fileCfg, exists, lErr := config.Load(cfgPath)
	if lErr != nil {
		return output.APIError("config_error", lErr.Error(), "", nil)
	}
	if !exists || len(fileCfg.Profiles) == 0 {
		return output.AuthError(
			"no logins configured yet",
			"Run 'wlp login add --url <url> --key <api_key> [--name <name>]' first.",
		)
	}
	if _, ok := fileCfg.Profiles[target]; !ok {
		names := make([]string, 0, len(fileCfg.Profiles))
		for k := range fileCfg.Profiles {
			names = append(names, k)
		}
		slices.Sort(names)
		return output.UsageError(
			fmt.Sprintf("profile %q not found", target),
			fmt.Sprintf("Available profiles: %s", strings.Join(names, ", ")),
		)
	}

	fileCfg.ActiveProfile = target
	if sErr := config.Save(cfgPath, fileCfg); sErr != nil {
		return output.APIError("config_error", sErr.Error(), "", nil)
	}

	res := map[string]any{
		"activeProfile": target,
		"url":           fileCfg.Profiles[target].URL,
		"configPath":    cfgPath,
	}
	w.WriteSuccess(res, func(out io.Writer) {
		fmt.Fprintf(out, "Switched active profile to %q (%s)\n", target, fileCfg.Profiles[target].URL)
	})
	return nil
}

func probeServer(c *client.Client, includeHealth bool) connectivityCheck {
	check := connectivityCheck{}
	if includeHealth {
		var h client.HealthStatus
		if err := c.Do("GET", "/api/health", nil, nil, &h); err == nil {
			check.Runtime = h.Runtime
		}
	}
	var st client.AuthStatus
	if err := c.Do("GET", "/api/auth/status", nil, nil, &st); err != nil {
		check.Reachable = false
		check.Error = err.Message
		return check
	}
	check.Reachable = true
	check.SetupRequired = st.SetupRequired
	check.Authenticated = st.Authenticated
	check.AuthDisabled = st.AuthDisabled
	check.Username = st.Username
	check.AuthMethod = st.AuthMethod
	return check
}

// --- digest ---

func (a *App) runDigest(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, []flagDef{
		{Name: "project"},
		{Name: "tag", Alias: "tags"},
		{Name: "type"},
		{Name: "epic"},
		{Name: "q"},
	})
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(
			fmt.Sprintf("unexpected argument: %s", pf.positionals[0]),
			"Usage: wlp digest [--project <id>] [--tag <t1,t2>] [--type <t>] [--epic <e>] [--q <kw>]",
		)
	}

	if pf.Seen("type") {
		if err := validateEnumCSV("type", pf.CSV("type"), schema.TaskTypes); err != nil {
			return err
		}
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}

	q := url.Values{}
	if v := strings.Join(pf.CSV("project"), ","); v != "" {
		q.Set("projectId", v)
	}
	if v := strings.Join(pf.CSV("tag"), ","); v != "" {
		q.Set("tag", v)
	}
	if v := strings.Join(pf.CSV("type"), ","); v != "" {
		q.Set("type", v)
	}
	if v := strings.Join(pf.CSV("epic"), ","); v != "" {
		q.Set("epic", v)
	}
	if v := strings.TrimSpace(pf.String("q")); v != "" {
		q.Set("q", v)
	}

	if opts.DryRun {
		dr := c.BuildDryRun("GET", "/api/digest", q, nil)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp client.DigestResponse
	if err := c.Do("GET", "/api/digest", q, nil, &resp); err != nil {
		return err
	}
	w.WriteSuccess(resp, func(out io.Writer) {
		renderDigest(out, resp.Digest)
	})
	return nil
}

// --- project ---

func (a *App) runProject(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if len(args) == 0 {
		return output.UsageError(
			"missing project subcommand",
			"Use one of: wlp project list | add",
		)
	}
	switch args[0] {
	case "list":
		return a.runProjectList(w, opts, args[1:])
	case "add":
		return a.runProjectAdd(w, opts, args[1:])
	default:
		return output.UsageError(
			fmt.Sprintf("unknown project subcommand: %s", args[0]),
			"Use one of: wlp project list | add",
		)
	}
}

func (a *App) runProjectList(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(fmt.Sprintf("unexpected argument: %s", pf.positionals[0]), "Usage: wlp project list")
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	if opts.DryRun {
		dr := c.BuildDryRun("GET", "/api/projects", nil, nil)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp client.ProjectsResponse
	if err := c.Do("GET", "/api/projects", nil, nil, &resp); err != nil {
		return err
	}
	w.WriteSuccess(resp, func(out io.Writer) {
		renderProjects(out, resp.Projects)
	})
	return nil
}

func (a *App) runProjectAdd(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, []flagDef{
		{Name: "name"},
		{Name: "prefix"},
		{Name: "color"},
		{Name: "id"},
	})
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(fmt.Sprintf("unexpected argument: %s", pf.positionals[0]), "Usage: wlp project add --name <n> [--prefix <p>] [--color <hex>]")
	}
	name := strings.TrimSpace(pf.String("name"))
	if name == "" {
		return output.UsageError("--name is required", "Usage: wlp project add --name <n> [--prefix <p>] [--color <hex>]")
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}

	payload := map[string]any{"name": name}
	if v := strings.TrimSpace(pf.String("prefix")); v != "" {
		payload["prefix"] = v
	}
	if v := strings.TrimSpace(pf.String("color")); v != "" {
		payload["color"] = v
	}
	if v := strings.TrimSpace(pf.String("id")); v != "" {
		payload["id"] = v
	}

	if opts.DryRun {
		dr := c.BuildDryRun("POST", "/api/projects", nil, payload)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp client.ProjectResponse
	if err := c.Do("POST", "/api/projects", nil, payload, &resp); err != nil {
		return err
	}
	w.WriteSuccess(resp, func(out io.Writer) {
		renderProject(out, resp.Project)
	})
	return nil
}

// --- task ---

func (a *App) runTask(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if len(args) == 0 {
		return output.UsageError(
			"missing task subcommand",
			"Use one of: list | get | add | edit | move | note | attach | archive | restore",
		)
	}
	switch args[0] {
	case "list":
		return a.runTaskList(w, opts, args[1:])
	case "get":
		return a.runTaskGet(w, opts, args[1:])
	case "add":
		return a.runTaskAdd(w, opts, args[1:])
	case "edit":
		return a.runTaskEdit(w, opts, args[1:])
	case "move":
		return a.runTaskMove(w, opts, args[1:])
	case "note":
		return a.runTaskNote(w, opts, args[1:])
	case "attach":
		return a.runTaskAttach(w, opts, args[1:])
	case "archive":
		return a.runTaskArchive(w, opts, args[1:], true)
	case "restore":
		return a.runTaskArchive(w, opts, args[1:], false)
	case "delete", "rm", "remove":
		return output.UsageError(
			"permanent task deletion is disabled in wlp CLI",
			"Use 'wlp task archive <code>' to cancel/archive a task; permanent deletion is only allowed in the web UI.",
		)
	default:
		return output.UsageError(
			fmt.Sprintf("unknown task subcommand: %s", args[0]),
			"Use one of: list | get | add | edit | move | note | attach | archive | restore",
		)
	}
}

func (a *App) runTaskList(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, []flagDef{
		{Name: "codes", Alias: "code"},
		{Name: "project"},
		{Name: "bucket"},
		{Name: "tag", Alias: "tags"},
		{Name: "type"},
		{Name: "quadrant"},
		{Name: "priority"},
		{Name: "urgency"},
		{Name: "epic"},
		{Name: "q"},
		{Name: "unblocked", IsBool: true},
		{Name: "archived"},
		{Name: "updated-since"},
		{Name: "limit"},
		{Name: "offset"},
		{Name: "full", IsBool: true},
		{Name: "include-detail", IsBool: true},
	})
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(fmt.Sprintf("unexpected argument: %s", pf.positionals[0]), "Usage: wlp task list [filters...]")
	}

	if pf.Seen("bucket") {
		if err := validateEnumCSV("bucket", pf.CSV("bucket"), schema.Buckets); err != nil {
			return err
		}
	}
	if pf.Seen("type") {
		if err := validateEnumCSV("type", pf.CSV("type"), schema.TaskTypes); err != nil {
			return err
		}
	}
	if pf.Seen("quadrant") {
		if err := validateEnumCSV("quadrant", pf.CSV("quadrant"), schema.Quadrants); err != nil {
			return err
		}
	}
	if pf.Seen("priority") {
		if err := validateEnumCSV("priority", pf.CSV("priority"), schema.Priorities); err != nil {
			return err
		}
	}
	if pf.Seen("urgency") {
		if err := validateEnumCSV("urgency", pf.CSV("urgency"), schema.Urgencies); err != nil {
			return err
		}
	}
	if pf.Seen("archived") {
		if err := validateEnumSingle("archived", pf.String("archived"), schema.ArchivedModes); err != nil {
			return err
		}
	}
	limit := 0
	if pf.Seen("limit") {
		n, err := pf.Int("limit")
		if err != nil {
			return err
		}
		if n < 1 {
			return output.UsageError("--limit must be >= 1", "Example: --limit 20")
		}
		limit = n
	}
	offset := 0
	if pf.Seen("offset") {
		n, err := pf.Int("offset")
		if err != nil {
			return err
		}
		if n < 0 {
			return output.UsageError("--offset must be >= 0", "Example: --offset 20")
		}
		offset = n
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}

	q := url.Values{}
	includeDetail := pf.Bool("include-detail")
	if includeDetail {
		q.Set("includeDetail", "1")
	} else if !pf.Bool("full") {
		q.Set("compact", "1")
	}
	if codes := parseTaskCodes(pf.Strings("codes")); len(codes) > 0 {
		q.Set("codes", strings.Join(codes, ","))
	}
	if v := strings.Join(pf.CSV("project"), ","); v != "" {
		q.Set("projectId", v)
	}
	if v := strings.Join(pf.CSV("bucket"), ","); v != "" {
		q.Set("bucket", v)
	}
	if v := strings.Join(pf.CSV("tag"), ","); v != "" {
		q.Set("tag", v)
	}
	if v := strings.Join(pf.CSV("type"), ","); v != "" {
		q.Set("type", v)
	}
	if v := strings.Join(pf.CSV("quadrant"), ","); v != "" {
		q.Set("quadrant", v)
	}
	if v := strings.Join(pf.CSV("priority"), ","); v != "" {
		q.Set("priority", v)
	}
	if v := strings.Join(pf.CSV("urgency"), ","); v != "" {
		q.Set("urgency", v)
	}
	if v := strings.Join(pf.CSV("epic"), ","); v != "" {
		q.Set("epic", v)
	}
	if v := strings.TrimSpace(pf.String("q")); v != "" {
		q.Set("q", v)
	}
	if pf.Bool("unblocked") {
		q.Set("unblockedOnly", "1")
	}
	if pf.Seen("archived") {
		q.Set("archived", strings.TrimSpace(pf.String("archived")))
	}
	if v := strings.TrimSpace(pf.String("updated-since")); v != "" {
		q.Set("updatedSince", v)
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	if pf.Seen("offset") {
		q.Set("offset", strconv.Itoa(offset))
	}

	if opts.DryRun {
		dr := c.BuildDryRun("GET", "/api/tasks", q, nil)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp client.TaskListResponse
	if err := c.Do("GET", "/api/tasks", q, nil, &resp); err != nil {
		return err
	}
	if resp.Tasks == nil {
		resp.Tasks = []client.Task{}
	}
	if resp.Total == 0 && len(resp.Tasks) > 0 {
		// Backward-compatible fallback for older servers that omit total/hasMore.
		resp.Total = len(resp.Tasks)
		if offset > 0 {
			if offset >= len(resp.Tasks) {
				resp.Tasks = []client.Task{}
			} else {
				resp.Tasks = resp.Tasks[offset:]
			}
		}
		if limit > 0 && len(resp.Tasks) > limit {
			resp.Tasks = resp.Tasks[:limit]
			resp.HasMore = true
		}
	}

	w.WriteSuccess(resp, func(out io.Writer) {
		renderTaskList(out, resp, includeDetail)
	})
	return nil
}

func parseTaskCodes(args []string) []string {
	var codes []string
	seen := make(map[string]bool)
	for _, arg := range args {
		for _, part := range strings.Split(arg, ",") {
			code := strings.TrimSpace(part)
			key := strings.ToUpper(code)
			if code != "" && !seen[key] {
				seen[key] = true
				codes = append(codes, code)
			}
		}
	}
	return codes
}

func (a *App) runTaskGet(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	codes := parseTaskCodes(pf.positionals)
	if len(codes) == 0 {
		return output.UsageError("task code is required", "Usage: wlp task get <code1> [code2 ...]")
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	method, path := "GET", "/api/tasks/batch"
	var query url.Values
	var body any
	switch {
	case len(codes) == 1:
		path = "/api/tasks/" + url.PathEscape(codes[0])
	case len(codes) <= 30:
		query = url.Values{"codes": {strings.Join(codes, ",")}}
	default:
		// Keep large batches out of the URL.
		method = "POST"
		body = map[string][]string{"codes": codes}
	}
	if opts.DryRun {
		dr := c.BuildDryRun(method, path, query, body)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	if len(codes) == 1 {
		var resp client.TaskDetailResponse
		if err := c.Do(method, path, query, body, &resp); err != nil {
			return err
		}
		w.WriteSuccess(resp, func(out io.Writer) { renderTaskDetail(out, resp) })
		return nil
	}

	var resp client.TaskBatchResponse
	if err := c.Do(method, path, query, body, &resp); err != nil {
		return err
	}
	if resp.Items == nil {
		resp.Items = []client.TaskDetailResponse{}
	}
	if resp.NotFound == nil {
		resp.NotFound = []string{}
	}
	w.WriteSuccess(resp, func(out io.Writer) { renderTaskBatch(out, resp) })
	return nil
}

var taskWriteFlagDefs = []flagDef{
	{Name: "title"},
	{Name: "project"},
	{Name: "bucket"},
	{Name: "type"},
	{Name: "priority"},
	{Name: "urgency"},
	{Name: "epic"},
	{Name: "tags", Alias: "tag"},
	{Name: "depends", Alias: "depends-on"},
	{Name: "ref"},
	{Name: "next"},
	{Name: "detail"},
	{Name: "sort-order"},
}

func (a *App) runTaskAdd(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, taskWriteFlagDefs)
	if err != nil {
		return err
	}
	if len(pf.positionals) > 0 {
		return output.UsageError(fmt.Sprintf("unexpected argument: %s", pf.positionals[0]), "Usage: wlp task add --title <t> [options...]")
	}
	title := strings.TrimSpace(pf.String("title"))
	if title == "" {
		return output.UsageError("--title is required", "Usage: wlp task add --title <t> [options...]")
	}

	payload, err := a.buildTaskPayload(pf, true)
	if err != nil {
		return err
	}
	payload["title"] = title

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	if opts.DryRun {
		dr := c.BuildDryRun("POST", "/api/tasks", nil, payload)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp client.TaskResponse
	if err := c.Do("POST", "/api/tasks", nil, payload, &resp); err != nil {
		return err
	}
	w.WriteSuccess(resp, func(out io.Writer) {
		renderTaskSummary(out, "Created", resp.Task)
	})
	return nil
}

var taskPatchFlagDefs = []flagDef{
	{Name: "add-tag", Alias: "add-tags"},
	{Name: "rm-tag", Alias: "rm-tags"},
	{Name: "add-depends", Alias: "add-depends-on"},
	{Name: "rm-depends", Alias: "rm-depends-on"},
	{Name: "add-ref", Alias: "add-refs"},
	{Name: "rm-ref", Alias: "rm-refs"},
	{Name: "note"},
	{Name: "expected-updated-at"},
}

var taskEditFlagDefs = slices.Concat(taskWriteFlagDefs, taskPatchFlagDefs)
var taskMoveFlagDefs = slices.Concat([]flagDef{{Name: "bucket"}, {Name: "next"}}, taskPatchFlagDefs)

func applyIncrementalFlags(pf *parsedFlags, payload map[string]any) *output.CLIError {
	for _, group := range []struct{ replace, add, remove string }{
		{"tags", "add-tag", "rm-tag"},
		{"depends", "add-depends", "rm-depends"},
		{"ref", "add-ref", "rm-ref"},
	} {
		if pf.Seen(group.replace) && (pf.Seen(group.add) || pf.Seen(group.remove)) {
			return output.UsageError(fmt.Sprintf("cannot combine --%s with --%s or --%s", group.replace, group.add, group.remove), "")
		}
	}

	for _, param := range []struct{ flag, field string }{
		{"add-tag", "addTags"},
		{"rm-tag", "removeTags"},
		{"add-depends", "addDependsOn"},
		{"rm-depends", "removeDependsOn"},
	} {
		if !pf.Seen(param.flag) {
			continue
		}
		values := pf.CSV(param.flag)
		if len(values) == 0 {
			return output.UsageError("--"+param.flag+" cannot be empty", "")
		}
		payload[param.field] = values
	}

	// Reference labels and URLs may contain commas. Each flag supplies one item.
	if pf.Seen("add-ref") {
		refs, err := parseExternalRefs("add-ref", pf.Strings("add-ref"))
		if err != nil {
			return err
		}
		payload["addExternalRefs"] = refs
	}
	if pf.Seen("rm-ref") {
		seen := make(map[string]bool)
		var refs []string
		for _, raw := range pf.Strings("rm-ref") {
			value := strings.TrimSpace(raw)
			if value == "" {
				return output.UsageError("--rm-ref cannot be empty", "Pass a reference label or URL.")
			}
			if !seen[value] {
				seen[value] = true
				refs = append(refs, value)
			}
		}
		payload["removeExternalRefs"] = refs
	}
	return nil
}

func (a *App) runTaskEdit(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, taskEditFlagDefs)
	if err != nil {
		return err
	}
	if len(pf.positionals) != 1 {
		return output.UsageError("task code is required", "Usage: wlp task edit <code> [options...]")
	}
	code := strings.TrimSpace(pf.positionals[0])
	if code == "" {
		return output.UsageError("task code cannot be empty", "Usage: wlp task edit <code> [options...]")
	}
	if pf.String("detail") == "-" && pf.String("note") == "-" {
		return output.UsageError("cannot read both --detail and --note from stdin", "Pass one of the values directly.")
	}
	return a.runTaskPatch(w, opts, code, "Updated", pf)
}

func (a *App) runTaskPatch(w *output.Writer, opts GlobalOptions, code, action string, pf *parsedFlags) *output.CLIError {
	payload, err := a.buildTaskPayload(pf, false)
	if err != nil {
		return err
	}
	if err := applyIncrementalFlags(pf, payload); err != nil {
		return err
	}
	noteText, err := a.readOptionalNote(pf)
	if err != nil {
		return err
	}
	if noteText != "" {
		payload["note"] = noteText
	}
	if len(payload) == 0 {
		return output.UsageError(
			"at least one field flag is required for edit",
			"Run 'wlp schema task.edit' to see editable fields.",
		)
	}
	if pf.Seen("expected-updated-at") {
		expectedUpdatedAt := strings.TrimSpace(pf.String("expected-updated-at"))
		if expectedUpdatedAt == "" {
			return output.UsageError(
				"--expected-updated-at cannot be empty",
				"Pass the task's updatedAt timestamp from 'wlp task get <code>'.",
			)
		}
		payload["expectedUpdatedAt"] = expectedUpdatedAt
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	path := "/api/tasks/" + url.PathEscape(code)
	if opts.DryRun {
		dr := c.BuildDryRun("PATCH", path, nil, payload)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp client.TaskResponse
	if err := c.Do("PATCH", path, nil, payload, &resp); err != nil {
		return err
	}
	if noteText == "" {
		resp.Note = nil
	} else if resp.Note == nil || resp.Note.ID == "" {
		// Older servers ignore note on PATCH. Only append after a successful update.
		var noteResp client.NoteResponse
		if err := c.Do("POST", path+"/notes", nil, map[string]string{"content": noteText}, &noteResp); err != nil {
			return err
		}
		resp.Note = &noteResp.Note
		if noteResp.TaskUpdatedAt != "" {
			resp.Task.UpdatedAt = noteResp.TaskUpdatedAt
		} else if noteResp.Note.CreatedAt != "" {
			resp.Task.UpdatedAt = noteResp.Note.CreatedAt
		}
	}
	w.WriteSuccess(resp, func(out io.Writer) {
		renderTaskSummary(out, action, resp.Task)
		if resp.Note != nil {
			renderNote(out, *resp.Note)
		}
	})
	return nil
}

func (a *App) buildTaskPayload(pf *parsedFlags, isCreate bool) (map[string]any, *output.CLIError) {
	payload := map[string]any{}

	if pf.Seen("title") && !isCreate {
		title := strings.TrimSpace(pf.String("title"))
		if title == "" {
			return nil, output.UsageError("--title cannot be empty", "")
		}
		payload["title"] = title
	}
	if pf.Seen("project") {
		if v := strings.TrimSpace(pf.String("project")); v != "" {
			payload["projectId"] = v
		}
	}
	if pf.Seen("bucket") {
		v := strings.TrimSpace(pf.String("bucket"))
		if err := validateEnumSingle("bucket", v, schema.Buckets); err != nil {
			return nil, err
		}
		payload["bucket"] = v
	}
	if pf.Seen("type") {
		v := strings.TrimSpace(pf.String("type"))
		if err := validateEnumSingle("type", v, schema.TaskTypes); err != nil {
			return nil, err
		}
		payload["type"] = v
	}
	if pf.Seen("priority") {
		v := strings.TrimSpace(pf.String("priority"))
		if err := validateEnumSingle("priority", v, schema.Priorities); err != nil {
			return nil, err
		}
		payload["priority"] = v
	}
	if pf.Seen("urgency") {
		v := strings.TrimSpace(pf.String("urgency"))
		if err := validateEnumSingle("urgency", v, schema.Urgencies); err != nil {
			return nil, err
		}
		payload["urgency"] = v
	}
	if pf.Seen("epic") {
		v := strings.TrimSpace(pf.String("epic"))
		if v == "" {
			payload["epic"] = nil
		} else {
			payload["epic"] = v
		}
	}
	if pf.Seen("tags") {
		tags := pf.CSV("tags")
		if tags == nil {
			tags = []string{}
		}
		payload["tags"] = tags
	}
	if pf.Seen("depends") {
		deps := pf.CSV("depends")
		if deps == nil {
			deps = []string{}
		}
		payload["dependsOn"] = deps
	}
	if pf.Seen("ref") {
		refs, err := parseExternalRefs("ref", pf.Strings("ref"))
		if err != nil {
			return nil, err
		}
		payload["externalRefs"] = refs
	}
	if pf.Seen("next") {
		payload["nextAction"] = pf.String("next")
	}
	if pf.Seen("detail") {
		detail, err := a.readTextOrStdin(pf.String("detail"))
		if err != nil {
			return nil, err
		}
		payload["detailMd"] = detail
	}
	if pf.Seen("sort-order") {
		n, err := pf.Int("sort-order")
		if err != nil {
			return nil, err
		}
		payload["sortOrder"] = n
	}
	return payload, nil
}

func (a *App) runTaskMove(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, taskMoveFlagDefs)
	if err != nil {
		return err
	}
	if len(pf.positionals) != 1 || strings.TrimSpace(pf.positionals[0]) == "" {
		return output.UsageError("task code is required", "Usage: wlp task move <code> --bucket <bucket> [options...]")
	}
	if strings.TrimSpace(pf.String("bucket")) == "" {
		return output.UsageError(
			"--bucket is required",
			"Allowed buckets: "+strings.Join(schema.Buckets, ", "),
		)
	}
	return a.runTaskPatch(w, opts, strings.TrimSpace(pf.positionals[0]), "Moved", pf)
}

func (a *App) runTaskNote(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) < 2 {
		return output.UsageError(
			"task code and note content are required",
			"Usage: wlp task note <code> <content|->",
		)
	}
	code := strings.TrimSpace(pf.positionals[0])
	rawContent := strings.Join(pf.positionals[1:], " ")
	content, err := a.readTextOrStdin(rawContent)
	if err != nil {
		return err
	}
	content = strings.TrimSpace(content)
	if content == "" {
		return output.UsageError("note content cannot be empty", "Provide non-empty note text or pipe via stdin with '-'.")
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}

	path := "/api/tasks/" + url.PathEscape(code) + "/notes"
	payload := map[string]any{"content": content}
	if opts.DryRun {
		dr := c.BuildDryRun("POST", path, nil, payload)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp client.NoteResponse
	if err := c.Do("POST", path, nil, payload, &resp); err != nil {
		return err
	}
	w.WriteSuccess(resp, func(out io.Writer) {
		renderNote(out, resp.Note)
	})
	return nil
}

func (a *App) runTaskArchive(w *output.Writer, opts GlobalOptions, args []string, archived bool) *output.CLIError {
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	action := "archive"
	if !archived {
		action = "restore"
	}
	if len(pf.positionals) != 1 {
		return output.UsageError("task code is required", fmt.Sprintf("Usage: wlp task %s <code>", action))
	}
	code := strings.TrimSpace(pf.positionals[0])
	if code == "" {
		return output.UsageError("task code cannot be empty", fmt.Sprintf("Usage: wlp task %s <code>", action))
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	path := "/api/tasks/" + url.PathEscape(code)
	payload := map[string]any{"archived": archived}

	if opts.DryRun {
		dr := c.BuildDryRun("PATCH", path, nil, payload)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp client.TaskResponse
	if err := c.Do("PATCH", path, nil, payload, &resp); err != nil {
		return err
	}
	verb := "Archived"
	if !archived {
		verb = "Restored"
	}
	w.WriteSuccess(resp, func(out io.Writer) {
		renderTaskSummary(out, verb, resp.Task)
	})
	return nil
}

// --- attachments ---

type compressionStats struct {
	OriginalBytes int    `json:"originalBytes"`
	FinalBytes    int    `json:"finalBytes"`
	Compressed    bool   `json:"compressed"`
	Encoder       string `json:"encoder"`
}

func attachmentBasename(name string) (string, *output.CLIError) {
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	name = strings.TrimSpace(name)
	if name == "." || name == ".." || !filepath.IsLocal(name) || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return "", output.UsageError("invalid attachment filename", "Choose a file name without directory components or control characters.")
	}
	return name, nil
}

func readAttachmentFile(path string) ([]byte, *output.CLIError) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, output.UsageError(err.Error(), "")
	}
	if !info.Mode().IsRegular() {
		return nil, output.UsageError("attachment must be a regular file", "Pass the path to a PNG, JPEG, WebP or GIF image.")
	}
	if info.Size() > client.MaxAttachmentBytes {
		return nil, output.UsageError("attachment exceeds the 20 MiB input limit", "")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, output.UsageError(err.Error(), "")
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, client.MaxAttachmentBytes+1))
	if err != nil {
		return nil, output.UsageError(err.Error(), "")
	}
	if len(data) == 0 {
		return nil, output.UsageError("attachment file is empty", "")
	}
	if len(data) > client.MaxAttachmentBytes {
		return nil, output.UsageError("attachment exceeds the 20 MiB input limit", "")
	}
	return data, nil
}

func (a *App) runTaskAttach(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, []flagDef{
		{Name: "note"}, {Name: "filename"}, {Name: "original", IsBool: true},
	})
	if err != nil {
		return err
	}
	if len(pf.positionals) != 2 || strings.TrimSpace(pf.positionals[0]) == "" {
		return output.UsageError("task code and image file are required", "Usage: wlp task attach <code> <file> [--note <text|->] [--filename <name>] [--original]")
	}
	code, file := strings.TrimSpace(pf.positionals[0]), pf.positionals[1]
	name := file
	if pf.Seen("filename") {
		name = pf.String("filename")
	}
	name, err = attachmentBasename(name)
	if err != nil {
		return err
	}
	data, err := readAttachmentFile(file)
	if err != nil {
		return err
	}
	image, prepErr := imgcomp.PrepareImage(data, name, imgcomp.Options{SkipCompress: pf.Bool("original")})
	if prepErr != nil {
		return output.UsageError(prepErr.Error(), "")
	}
	note, err := a.readOptionalNote(pf)
	if err != nil {
		return err
	}
	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	path := "/api/tasks/" + url.PathEscape(code) + "/attachments"
	stats := compressionStats{
		OriginalBytes: image.OriginalBytes, FinalBytes: image.FinalBytes,
		Compressed: image.Compressed, Encoder: image.Encoder,
	}
	if opts.DryRun {
		dr := struct {
			client.DryRunRequest
			Filename    string           `json:"filename"`
			ContentType string           `json:"contentType"`
			Compression compressionStats `json:"compression"`
			Note        string           `json:"note,omitempty"`
		}{c.BuildDryRun("POST", path, nil, nil), image.Filename, image.ContentType, stats, note}
		dr.Headers["Content-Type"] = "multipart/form-data"
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	fields := map[string]string{"filename": image.Filename}
	if note != "" {
		fields["note"] = note
	}
	var resp client.AttachmentUploadResponse
	if err := c.DoMultipart(path, "file", image.Filename, image.ContentType, image.Data, fields, &resp); err != nil {
		return err
	}
	markdown := fmt.Sprintf("![%s](%s)", resp.Attachment.Filename, resp.Attachment.URL)
	result := map[string]any{"attachment": resp.Attachment, "compression": stats, "markdown": markdown}
	if resp.Note != nil {
		result["note"] = resp.Note
	}
	w.WriteSuccess(result, func(out io.Writer) { renderAttachmentUpload(out, resp, stats, markdown) })
	return nil
}

func (a *App) runAttachment(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	const usage = "Use 'wlp attachment list <code>' or 'wlp attachment download <id> [-o <path>]'."
	if len(args) == 0 {
		return output.UsageError("missing attachment subcommand", usage)
	}
	switch args[0] {
	case "list":
		return a.runAttachmentList(w, opts, args[1:])
	case "download":
		return a.runAttachmentDownload(w, opts, args[1:])
	case "delete", "rm", "remove":
		return output.UsageError("permanent attachment deletion is disabled in wlp CLI; delete attachments in the web UI", "")
	default:
		return output.UsageError("unknown attachment subcommand: "+args[0], usage)
	}
}

func (a *App) runAttachmentList(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) != 1 || strings.TrimSpace(pf.positionals[0]) == "" {
		return output.UsageError("task code is required", "Usage: wlp attachment list <code>")
	}
	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	path := "/api/tasks/" + url.PathEscape(strings.TrimSpace(pf.positionals[0])) + "/attachments"
	if opts.DryRun {
		dr := c.BuildDryRun("GET", path, nil, nil)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}
	var resp client.AttachmentsResponse
	if err := c.Do("GET", path, nil, nil, &resp); err != nil {
		return err
	}
	w.WriteSuccess(resp, func(out io.Writer) { renderAttachmentList(out, resp.Attachments) })
	return nil
}

func (a *App) runAttachmentDownload(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	// The shared command parser accepts long flags only.
	args = slices.Clone(args)
	for i := 0; i < len(args) && args[i] != "--"; i++ {
		if args[i] == "-o" || strings.HasPrefix(args[i], "-o=") {
			args[i] = "--out" + strings.TrimPrefix(args[i], "-o")
		}
		if args[i] == "--out" {
			i++ // Leave the value untouched.
		}
	}
	pf, err := parseCommandArgs(args, []flagDef{{Name: "out"}})
	if err != nil {
		return err
	}
	if len(pf.positionals) != 1 || strings.TrimSpace(pf.positionals[0]) == "" {
		return output.UsageError("attachment ID is required", "Usage: wlp attachment download <id> [-o <path> | --out <path>]")
	}
	id, dest := strings.TrimSpace(pf.positionals[0]), pf.String("out")
	if pf.Seen("out") && (strings.TrimSpace(dest) == "" || len(pf.Strings("out")) != 1) {
		return output.UsageError("specify a single output path with -o or --out", "")
	}
	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	path := "/api/attachments/" + url.PathEscape(id)
	if opts.DryRun {
		dr := c.BuildDryRun("GET", path, nil, nil)
		dr.Headers["Accept"] = "*/*"
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}
	data, contentType, filename, err := c.DoDownload(path)
	if err != nil {
		return err
	}
	flags := os.O_WRONLY | os.O_CREATE
	if dest == "" {
		if filename == "" {
			_, ext, _ := imgcomp.DetectImageFormat(data)
			filename = id + ext
		}
		dest, err = attachmentBasename(filename)
		if err != nil {
			return err
		}
		// A server-suggested filename must never overwrite a file or follow a symlink.
		flags |= os.O_EXCL
	} else {
		flags |= os.O_TRUNC
	}
	f, fileErr := os.OpenFile(dest, flags, 0600)
	if fileErr != nil {
		return output.UsageError(fileErr.Error(), "Choose another output path with --out.")
	}
	_, writeErr := f.Write(data)
	if err := errors.Join(writeErr, f.Close()); err != nil {
		return output.UsageError(err.Error(), "")
	}
	result := map[string]any{"id": id, "path": dest, "bytes": len(data), "contentType": contentType}
	w.WriteSuccess(result, func(out io.Writer) {
		fmt.Fprintf(out, "Downloaded %s to %s (%s, %s)\n", id, dest, humanSize(int64(len(data))), contentType)
	})
	return nil
}

// --- api escape hatch ---

func (a *App) runAPI(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	pf, err := parseCommandArgs(args, []flagDef{
		{Name: "params", Alias: "param"},
		{Name: "data"},
	})
	if err != nil {
		return err
	}
	if len(pf.positionals) != 2 {
		return output.UsageError(
			"METHOD and PATH are required",
			"Usage: wlp api <GET|POST|PATCH|PUT> <PATH> [--params k=v,...] [--data <json|->]",
		)
	}

	method := strings.ToUpper(strings.TrimSpace(pf.positionals[0]))
	if method == "DELETE" {
		return &output.CLIError{
			Code:    output.ExitUsage,
			Type:    "forbidden_operation",
			Message: "DELETE requests are disabled in wlp CLI",
			Hint:    "Permanent deletion is restricted to human interaction in the web UI. Use 'wlp task archive <code>' instead.",
		}
	}
	if !slices.Contains(schema.APIMethods, method) {
		return output.UsageError(
			fmt.Sprintf("unsupported HTTP method %q", method),
			"Allowed methods: "+strings.Join(schema.APIMethods, ", "),
		)
	}

	reqPath := strings.TrimSpace(pf.positionals[1])
	if reqPath == "" || strings.Contains(reqPath, "://") {
		return output.UsageError(
			fmt.Sprintf("invalid API path %q", reqPath),
			"Provide a relative path such as /api/views or /api/tasks.",
		)
	}
	if !strings.HasPrefix(reqPath, "/") {
		reqPath = "/" + reqPath
	}

	q := url.Values{}
	if idx := strings.IndexByte(reqPath, '?'); idx != -1 {
		parsedQ, qErr := url.ParseQuery(reqPath[idx+1:])
		if qErr != nil {
			return output.UsageError(fmt.Sprintf("invalid query string in path: %v", qErr), "")
		}
		for k, vals := range parsedQ {
			for _, v := range vals {
				q.Add(k, v)
			}
		}
		reqPath = reqPath[:idx]
	}

	for _, rawParam := range pf.Strings("params") {
		pairs, pErr := parseAPIParamsEntry(rawParam)
		if pErr != nil {
			return pErr
		}
		for _, kv := range pairs {
			q.Add(kv[0], kv[1])
		}
	}

	var body any
	if pf.Seen("data") {
		rawData, rErr := a.readTextOrStdin(pf.String("data"))
		if rErr != nil {
			return rErr
		}
		if err := json.Unmarshal([]byte(rawData), &body); err != nil {
			return output.UsageError(
				fmt.Sprintf("invalid JSON in --data: %v", err),
				"Pass valid JSON string or pipe JSON with '--data -'.",
			)
		}
	}

	c, _, err := resolveClient(opts)
	if err != nil {
		return err
	}
	if opts.DryRun {
		dr := c.BuildDryRun(method, reqPath, q, body)
		w.WriteSuccess(dr, func(out io.Writer) { w.WritePrettyJSON(dr) })
		return nil
	}

	var resp any
	if err := c.Do(method, reqPath, q, body, &resp); err != nil {
		return err
	}
	w.WriteSuccess(resp, func(out io.Writer) {
		w.WritePrettyJSON(resp)
	})
	return nil
}

// --- schema ---

func (a *App) runSchema(w *output.Writer, opts GlobalOptions, args []string) *output.CLIError {
	if err := rejectDryRun(opts, "schema"); err != nil {
		return err
	}
	pf, err := parseCommandArgs(args, nil)
	if err != nil {
		return err
	}
	if len(pf.positionals) == 0 {
		list := schema.List()
		w.WriteSuccess(map[string]any{"commands": list}, func(out io.Writer) {
			renderSchemaList(out, list)
		})
		return nil
	}

	key := strings.Join(pf.positionals, ".")
	spec, ok := schema.Lookup(key)
	if !ok {
		return output.UsageError(
			fmt.Sprintf("unknown schema command %q", key),
			"Available commands: "+strings.Join(schema.Names(), ", "),
		)
	}
	w.WriteSuccess(map[string]any{"schema": spec}, func(out io.Writer) {
		w.WritePrettyJSON(spec)
	})
	return nil
}

// --- version ---

func (a *App) runVersion(w *output.Writer, opts GlobalOptions) *output.CLIError {
	if err := rejectDryRun(opts, "version"); err != nil {
		return err
	}
	info := map[string]string{
		"version":   Version,
		"commit":    Commit,
		"buildDate": BuildDate,
		"goVersion": runtime.Version(),
		"platform":  runtime.GOOS + "/" + runtime.GOARCH,
	}
	w.WriteSuccess(info, func(out io.Writer) {
		fmt.Fprintf(out, "wlp %s (commit=%s, built=%s, %s)\n", Version, Commit, BuildDate, info["platform"])
	})
	return nil
}

// --- Helpers ---

func (a *App) readOptionalNote(pf *parsedFlags) (string, *output.CLIError) {
	if !pf.Seen("note") {
		return "", nil
	}
	text, err := a.readTextOrStdin(pf.String("note"))
	if err != nil {
		return "", err
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return "", output.UsageError("--note cannot be empty", "Provide non-empty note text or pipe via stdin with '-'.")
	}
	return text, nil
}

func (a *App) readTextOrStdin(val string) (string, *output.CLIError) {
	if val != "-" {
		return val, nil
	}
	if a.Stdin == nil {
		return "", output.UsageError("stdin is unavailable", "Pass value directly instead of '-'.")
	}
	data, err := io.ReadAll(io.LimitReader(a.Stdin, 4<<20)) // 4 MiB limit
	if err != nil {
		return "", output.UsageError(fmt.Sprintf("failed to read stdin: %v", err), "")
	}
	return string(data), nil
}

func validateEnumSingle(flagName, val string, allowed []string) *output.CLIError {
	if slices.Contains(allowed, val) {
		return nil
	}
	return output.UsageError(
		fmt.Sprintf("invalid value %q for --%s", val, flagName),
		fmt.Sprintf("Allowed values: %s", strings.Join(allowed, ", ")),
	)
}

func validateEnumCSV(flagName string, values, allowed []string) *output.CLIError {
	for _, v := range values {
		if !slices.Contains(allowed, v) {
			return output.UsageError(
				fmt.Sprintf("invalid value %q for --%s", v, flagName),
				fmt.Sprintf("Allowed values: %s", strings.Join(allowed, ", ")),
			)
		}
	}
	return nil
}

func isParamKey(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isLetter := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
		isDigit := c >= '0' && c <= '9'
		isAllowedPunct := c == '_' || c == '-' || c == '.'
		if i == 0 && !isLetter {
			return false
		}
		if !isLetter && !isDigit && !isAllowedPunct {
			return false
		}
	}
	return true
}

func parseAPIParamsEntry(rawParam string) ([][2]string, *output.CLIError) {
	var out [][2]string
	for _, ampPart := range strings.Split(rawParam, "&") {
		ampPart = strings.TrimSpace(ampPart)
		if ampPart == "" {
			continue
		}
		// Support comma-separated values like bucket=ready,in_progress while staying
		// backward-compatible with legacy k1=v1,k2=v2 when a comma segment starts with key=.
		rawPieces := strings.Split(ampPart, ",")
		merged := make([]string, 0, len(rawPieces))
		for _, piece := range rawPieces {
			trimmed := strings.TrimSpace(piece)
			if len(merged) == 0 {
				merged = append(merged, trimmed)
				continue
			}
			if k, _, hasEq := strings.Cut(trimmed, "="); hasEq && isParamKey(strings.TrimSpace(k)) {
				merged = append(merged, trimmed)
			} else {
				merged[len(merged)-1] = merged[len(merged)-1] + "," + trimmed
			}
		}
		for _, pair := range merged {
			pair = strings.TrimSpace(pair)
			if pair == "" {
				continue
			}
			k, v, ok := strings.Cut(pair, "=")
			if !ok || strings.TrimSpace(k) == "" {
				return nil, output.UsageError(
					fmt.Sprintf("invalid --params entry %q", pair),
					"Use repeatable --params k=v or '&'-separated pairs (e.g. --params bucket=ready,in_progress --params compact=1).",
				)
			}
			out = append(out, [2]string{strings.TrimSpace(k), strings.TrimSpace(v)})
		}
	}
	return out, nil
}

func parseExternalRefs(flag string, raws []string) ([]client.ExternalRef, *output.CLIError) {
	refs := make([]client.ExternalRef, 0, len(raws))
	for _, raw := range raws {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			if flag == "add-ref" {
				return nil, output.UsageError("--add-ref cannot be empty", "Pass a reference label or label=url.")
			}
			continue
		}
		label, refURL, hasEq := strings.Cut(trimmed, "=")
		label = strings.TrimSpace(label)
		refURL = strings.TrimSpace(refURL)
		if label == "" {
			return nil, output.UsageError(
				fmt.Sprintf("invalid --%s %q: label cannot be empty", flag, raw),
				fmt.Sprintf("Use format: --%s \"Label=https://example.com\"", flag),
			)
		}
		if hasEq && refURL != "" {
			parsed, err := url.Parse(refURL)
			if err != nil || parsed.Scheme == "" || !slices.Contains([]string{"http", "https", "mailto"}, strings.ToLower(parsed.Scheme)) {
				return nil, output.UsageError(
					fmt.Sprintf("invalid --%s URL %q", flag, refURL),
					"URL must use http://, https://, or mailto:.",
				)
			}
		}
		refs = append(refs, client.ExternalRef{
			Label: label,
			URL:   refURL,
		})
	}
	return refs, nil
}
