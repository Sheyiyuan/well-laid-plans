package commands

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"well-laid-plans/cli/internal/client"
	"well-laid-plans/cli/internal/config"
	"well-laid-plans/cli/internal/output"
	"well-laid-plans/cli/internal/schema"
)

type testEnvelope struct {
	OK    bool            `json:"ok"`
	Data  json.RawMessage `json:"data"`
	Error *struct {
		Type    string         `json:"type"`
		Message string         `json:"message"`
		Hint    string         `json:"hint"`
		Details map[string]any `json:"details"`
	} `json:"error"`
}

func runCLI(t *testing.T, stdin string, args ...string) (int, testEnvelope, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	app := &App{
		Stdin:  strings.NewReader(stdin),
		Stdout: &stdout,
		Stderr: &stderr,
	}
	code := app.Run(args)
	raw := stdout.String()
	var env testEnvelope
	_ = json.Unmarshal([]byte(raw), &env)
	return code, env, raw
}

func isolateConfig(t *testing.T) string {
	t.Helper()
	cfgPath := filepath.Join(t.TempDir(), "wlp", "config.json")
	t.Setenv("WLP_CONFIG", cfgPath)
	t.Setenv("WLP_URL", "")
	t.Setenv("WLP_API_KEY", "")
	t.Setenv("WLP_PROFILE", "")
	return cfgPath
}

func TestDigestAndAuthHeader(t *testing.T) {
	isolateConfig(t)

	var gotAuth, gotProject, gotTag string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/digest" || r.Method != http.MethodGet {
			http.NotFound(w, r)
			return
		}
		gotAuth = r.Header.Get("Authorization")
		gotProject = r.URL.Query().Get("projectId")
		gotTag = r.URL.Query().Get("tag")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"digest": {
				"total": 4,
				"counts": {"in_progress": 1, "ready": 2, "watch": 1, "needs_decision": 0, "done": 0},
				"quadrants": {"Q1": 1, "Q2": 2, "Q3": 1, "Q4": 0},
				"recommended": {"id":"1","code":"T-001","projectId":"mobile","title":"Ship CLI","bucket":"ready","type":"feature","priority":"P1","urgency":"urgent","quadrant":"Q1","nextAction":"Run tests","isBlocked":false},
				"blockedCount": 1,
				"updatedAt": "2026-01-01T00:00:00Z"
			}
		}`))
	}))
	defer srv.Close()

	code, env, raw := runCLI(t, "",
		"digest",
		"--url", srv.URL,
		"--key", "wlp_secret_token",
		"--project", "mobile",
		"--tag", "ios,auth",
	)
	if code != output.ExitOK {
		t.Fatalf("expected exit 0, got %d; raw=%s", code, raw)
	}
	if !env.OK {
		t.Fatalf("expected ok=true, raw=%s", raw)
	}
	if gotAuth != "Bearer wlp_secret_token" {
		t.Fatalf("expected Bearer auth header, got %q", gotAuth)
	}
	if gotProject != "mobile" || gotTag != "ios,auth" {
		t.Fatalf("unexpected query params: projectId=%q tag=%q", gotProject, gotTag)
	}
}

func TestTaskAddWithDetailFromStdin(t *testing.T) {
	isolateConfig(t)

	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/tasks" {
			http.NotFound(w, r)
			return
		}
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Errorf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"task":{"id":"1","code":"T-010","projectId":"core","title":"Write docs","bucket":"ready","type":"feature","priority":"P1","urgency":"soon","quadrant":"Q1","nextAction":"Draft outline","detailMd":"# Spec\nLine 2","isBlocked":false}}`))
	}))
	defer srv.Close()

	mdInput := "# Spec\nLine 2"
	code, env, raw := runCLI(t, mdInput,
		"task", "add",
		"--url", srv.URL,
		"--key", "k1",
		"--title", "Write docs",
		"--project", "core",
		"--priority", "P1",
		"--urgency", "soon",
		"--tags", "docs,cli",
		"--depends", "T-001,Waiting on API freeze",
		"--ref", "PRD=https://example.com/prd",
		"--next", "Draft outline",
		"--detail", "-",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("expected ok exit 0, got code=%d raw=%s", code, raw)
	}
	if gotBody["detailMd"] != mdInput {
		t.Fatalf("expected detailMd=%q, got %#v", mdInput, gotBody["detailMd"])
	}
	deps, ok := gotBody["dependsOn"].([]any)
	if !ok || len(deps) != 2 || deps[0] != "T-001" || deps[1] != "Waiting on API freeze" {
		t.Fatalf("unexpected dependsOn: %#v", gotBody["dependsOn"])
	}
	refs, ok := gotBody["externalRefs"].([]any)
	if !ok || len(refs) != 1 {
		t.Fatalf("unexpected externalRefs: %#v", gotBody["externalRefs"])
	}
}

func TestTaskEditPartialUpdate(t *testing.T) {
	isolateConfig(t)

	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPatch || r.URL.Path != "/api/tasks/T-010" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"task":{"id":"1","code":"T-010","title":"Write docs","bucket":"ready","type":"feature","priority":"P0","urgency":"urgent","quadrant":"Q1"}}`))
	}))
	defer srv.Close()

	// Test interspersed flags after positional code
	code, env, raw := runCLI(t, "",
		"task", "edit", "T-010",
		"--priority", "P0",
		"--epic", "",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("expected exit 0, got %d raw=%s", code, raw)
	}
	if len(gotBody) != 2 || gotBody["priority"] != "P0" {
		t.Fatalf("expected only priority and epic in PATCH body, got %#v", gotBody)
	}
	if v, exists := gotBody["epic"]; !exists || v != nil {
		t.Fatalf("expected epic to be explicitly null when cleared, got %#v", gotBody["epic"])
	}
}

func TestTaskMoveWithNoteAndArchive(t *testing.T) {
	isolateConfig(t)

	var calls []string
	var patchBody, noteBody, archiveBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPatch && r.URL.Path == "/api/tasks/T-005":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, hasArchived := body["archived"]; hasArchived {
				archiveBody = body
				_, _ = w.Write([]byte(`{"task":{"id":"5","code":"T-005","title":"Demo","bucket":"done","priority":"P2","urgency":"normal","quadrant":"Q4","type":"feature","archivedAt":"2026-01-02T00:00:00Z"}}`))
			} else {
				patchBody = body
				_, _ = w.Write([]byte(`{"task":{"id":"5","code":"T-005","title":"Demo","bucket":"done","priority":"P2","urgency":"normal","quadrant":"Q4","type":"feature","nextAction":"Done"}}`))
			}
		case r.Method == http.MethodPost && r.URL.Path == "/api/tasks/T-005/notes":
			_ = json.NewDecoder(r.Body).Decode(&noteBody)
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"note":{"id":"n1","taskCode":"T-005","content":"Shipped","createdAt":"2026-01-02T00:00:05Z"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	code, env, raw := runCLI(t, "",
		"task", "move", "T-005",
		"--bucket", "done",
		"--next", "Done",
		"--note", "Shipped",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("move failed: code=%d raw=%s", code, raw)
	}
	if len(calls) != 2 || calls[0] != "PATCH /api/tasks/T-005" || calls[1] != "POST /api/tasks/T-005/notes" {
		t.Fatalf("unexpected call sequence: %v", calls)
	}
	if patchBody["bucket"] != "done" || noteBody["content"] != "Shipped" {
		t.Fatalf("unexpected payloads: patch=%#v note=%#v", patchBody, noteBody)
	}
	var moveData struct {
		Task struct {
			UpdatedAt string `json:"updatedAt"`
		} `json:"task"`
	}
	if err := json.Unmarshal(env.Data, &moveData); err != nil {
		t.Fatalf("unmarshal move data: %v", err)
	}
	if moveData.Task.UpdatedAt != "2026-01-02T00:00:05Z" {
		t.Fatalf("expected task.updatedAt fallback to note.createdAt, got %q raw=%s", moveData.Task.UpdatedAt, raw)
	}

	code, env, raw = runCLI(t, "", "task", "archive", "T-005", "--url", srv.URL, "--key", "k1")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("archive failed: code=%d raw=%s", code, raw)
	}
	if archiveBody["archived"] != true {
		t.Fatalf("expected archived=true, got %#v", archiveBody)
	}
}

func TestDryRunNoRequestAndRedactsAuth(t *testing.T) {
	isolateConfig(t)

	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	code, env, raw := runCLI(t, "",
		"task", "add",
		"--title", "Dry run check",
		"--priority", "P0",
		"--url", srv.URL,
		"--key", "super_secret_key_value",
		"--dry-run",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("dry-run failed: code=%d raw=%s", code, raw)
	}
	if called {
		t.Fatal("server should not be called during --dry-run")
	}
	if strings.Contains(raw, "super_secret_key_value") {
		t.Fatalf("dry-run leaked API key in output: %s", raw)
	}
	if !strings.Contains(raw, `"Authorization":"Bearer [REDACTED]"`) {
		t.Fatalf("expected redacted Authorization header, got: %s", raw)
	}
	if !strings.Contains(raw, `"method":"POST"`) || !strings.Contains(raw, `/api/tasks`) {
		t.Fatalf("expected POST /api/tasks preview, got: %s", raw)
	}
}

func TestAuthErrorsReturnExitCode3(t *testing.T) {
	isolateConfig(t)

	// 1. Unconfigured server -> exit code 3
	code, env, raw := runCLI(t, "", "digest")
	if code != output.ExitAuth || env.OK || env.Error == nil || env.Error.Type != "auth_error" {
		t.Fatalf("expected exit 3 auth_error when unconfigured, got code=%d raw=%s", code, raw)
	}

	// 2. HTTP 401 from server -> exit code 3
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"Unauthorized"}`))
	}))
	defer srv.Close()

	code, env, raw = runCLI(t, "", "digest", "--url", srv.URL, "--key", "bad_key")
	if code != output.ExitAuth || env.OK || env.Error == nil || env.Error.Type != "auth_error" {
		t.Fatalf("expected exit 3 auth_error on 401, got code=%d raw=%s", code, raw)
	}
}

func TestDeleteGuardrails(t *testing.T) {
	isolateConfig(t)

	code, env, raw := runCLI(t, "", "task", "delete", "T-001")
	if code != output.ExitUsage || env.OK {
		t.Fatalf("expected exit 2 for task delete, got code=%d raw=%s", code, raw)
	}

	code, env, raw = runCLI(t, "", "api", "DELETE", "/api/tasks/T-001", "--url", "http://127.0.0.1:9999", "--key", "k")
	if code != output.ExitUsage || env.OK || env.Error == nil || env.Error.Type != "forbidden_operation" {
		t.Fatalf("expected exit 2 forbidden_operation for api DELETE, got code=%d raw=%s", code, raw)
	}

	for _, action := range []string{"delete", "rm", "remove"} {
		code, env, raw = runCLI(t, "", "attachments", action, "att1")
		if code != output.ExitUsage || env.Error == nil || env.Error.Type != "usage_error" ||
			!strings.Contains(env.Error.Message, "permanent attachment deletion is disabled") || !strings.Contains(env.Error.Message, "web UI") {
			t.Errorf("unexpected attachment guardrail: %d %s", code, raw)
		}
	}
}

func TestSchemaIntrospectionAndConfigInit(t *testing.T) {
	cfgPath := isolateConfig(t)

	// 1. wlp schema (all commands)
	code, env, raw := runCLI(t, "", "schema")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("schema list failed: code=%d raw=%s", code, raw)
	}
	if !strings.Contains(raw, `"task.add"`) || !strings.Contains(raw, `"digest"`) || !strings.Contains(raw, `"login.add"`) || !strings.Contains(raw, `"login.list"`) || !strings.Contains(raw, `"login.default"`) || !strings.Contains(raw, `"login.delete"`) || !strings.Contains(raw, `"login.status"`) {
		t.Fatalf("schema list missing expected commands: %s", raw)
	}

	// 2. wlp schema task.add (enums check)
	code, env, raw = runCLI(t, "", "schema", "task.add")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("schema task.add failed: code=%d raw=%s", code, raw)
	}
	for _, token := range []string{`"P0"`, `"P3"`, `"urgent"`, `"in_progress"`, `"needs_decision"`, `"decision"`} {
		if !strings.Contains(raw, token) {
			t.Fatalf("schema task.add missing enum %s in %s", token, raw)
		}
	}

	// 3. wlp config init + status + use
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/health":
			_, _ = w.Write([]byte(`{"ok":true,"runtime":"node"}`))
		case "/api/auth/status":
			_, _ = w.Write([]byte(`{"setupRequired":false,"authenticated":true,"authDisabled":false,"authMethod":"api_key"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	code, env, raw = runCLI(t, "", "config", "init", "--url", srv.URL, "--key", "wlp_key_abc123", "--profile", "staging")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("config init failed: code=%d raw=%s", code, raw)
	}
	if !strings.Contains(raw, cfgPath) || !strings.Contains(raw, `"authenticated":true`) {
		t.Fatalf("unexpected config init response: %s", raw)
	}

	code, env, raw = runCLI(t, "", "config", "status")
	if code != output.ExitOK || !env.OK || !strings.Contains(raw, `"profile":"staging"`) || !strings.Contains(raw, `"reachable":true`) {
		t.Fatalf("unexpected config status response: code=%d raw=%s", code, raw)
	}
}

func TestTaskListCompactLimitAndAPIEscapeHatch(t *testing.T) {
	isolateConfig(t)

	var gotCompact, gotUnblocked, gotBucket, gotViewName string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/tasks":
			gotCompact = r.URL.Query().Get("compact")
			gotUnblocked = r.URL.Query().Get("unblockedOnly")
			gotBucket = r.URL.Query().Get("bucket")
			_, _ = w.Write([]byte(`{
				"tasks": [
					{"id":"1","code":"T-001","projectId":"p1","title":"One","bucket":"ready","type":"feature","priority":"P0","urgency":"urgent","quadrant":"Q1"},
					{"id":"2","code":"T-002","projectId":"p1","title":"Two","bucket":"ready","type":"bug","priority":"P1","urgency":"soon","quadrant":"Q1"}
				],
				"tags": ["cli"],
				"epics": []
			}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/views":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if v, ok := body["name"].(string); ok {
				gotViewName = v
			}
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"view":{"id":"v1","name":"Q1 Bugs"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	code, env, raw := runCLI(t, "",
		"task", "list",
		"--url", srv.URL,
		"--key", "k1",
		"--bucket", "ready",
		"--unblocked",
		"--limit", "1",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("task list failed: code=%d raw=%s", code, raw)
	}
	if gotCompact != "1" || gotUnblocked != "1" || gotBucket != "ready" {
		t.Fatalf("unexpected query params: compact=%q unblocked=%q bucket=%q", gotCompact, gotUnblocked, gotBucket)
	}
	if !strings.Contains(raw, `"total":2`) || !strings.Contains(raw, `"hasMore":true`) {
		t.Fatalf("expected total=2 and hasMore=true in %s", raw)
	}

	code, env, raw = runCLI(t, `{"name":"Q1 Bugs"}`,
		"api", "POST", "/api/views",
		"--data", "-",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitOK || !env.OK || gotViewName != "Q1 Bugs" {
		t.Fatalf("api POST failed: code=%d gotViewName=%q raw=%s", code, gotViewName, raw)
	}
}

func TestLoginMultiInstanceLifecycle(t *testing.T) {
	cfgPath := isolateConfig(t)

	var gotAuthA, gotAuthB string
	newMockServer := func(total int, authSink *string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			*authSink = r.Header.Get("Authorization")
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/health":
				_, _ = w.Write([]byte(`{"ok":true,"runtime":"node"}`))
			case "/api/auth/status":
				_, _ = w.Write([]byte(`{"setupRequired":false,"authenticated":true,"authDisabled":false,"authMethod":"api_key"}`))
			case "/api/digest":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"digest": map[string]any{
						"total":        total,
						"counts":       map[string]int{"in_progress": 0, "ready": total, "watch": 0, "needs_decision": 0, "done": 0},
						"quadrants":    map[string]int{"Q1": total, "Q2": 0, "Q3": 0, "Q4": 0},
						"blockedCount": 0,
						"updatedAt":    "2026-01-01T00:00:00Z",
					},
				})
			default:
				http.NotFound(w, r)
			}
		}))
	}

	srvA := newMockServer(11, &gotAuthA)
	defer srvA.Close()
	srvB := newMockServer(22, &gotAuthB)
	defer srvB.Close()

	derivedA := config.DeriveInstanceName(srvA.URL)

	// 1. Add first login without --name (auto-derived) and with trailing /mcp/ (auto-stripped).
	// Since config is empty, it automatically becomes the default login.
	code, env, raw := runCLI(t, "",
		"login", "add",
		"--url", srvA.URL+"/mcp/",
		"--key", "wlp_alpha_key_1111",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("login add #1 failed: code=%d raw=%s", code, raw)
	}
	var addResp1 struct {
		Name    string `json:"name"`
		URL     string `json:"url"`
		Default bool   `json:"default"`
		Active  string `json:"active"`
	}
	if err := json.Unmarshal(env.Data, &addResp1); err != nil {
		t.Fatalf("unmarshal add #1: %v", err)
	}
	if addResp1.Name != derivedA || addResp1.URL != srvA.URL || !addResp1.Default || addResp1.Active != derivedA {
		t.Fatalf("unexpected add #1 data: %+v", addResp1)
	}

	// 2. Add second login with explicit --name and trailing /API, without --default.
	// Original default must remain unchanged.
	code, env, raw = runCLI(t, "",
		"login", "add",
		"--url", srvB.URL+"/API",
		"--key", "wlp_work_key_2222",
		"--name", "work",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("login add #2 failed: code=%d raw=%s", code, raw)
	}
	var addResp2 struct {
		Name    string `json:"name"`
		URL     string `json:"url"`
		Default bool   `json:"default"`
		Active  string `json:"active"`
	}
	_ = json.Unmarshal(env.Data, &addResp2)
	if addResp2.Name != "work" || addResp2.URL != srvB.URL || addResp2.Default || addResp2.Active != derivedA {
		t.Fatalf("unexpected add #2 data (expected default unchanged): %+v", addResp2)
	}

	// 3. Add third login with explicit --name and --default.
	code, env, raw = runCLI(t, "",
		"login", "add",
		"--url", srvB.URL,
		"--key", "wlp_zeta_key_3333",
		"--name", "zeta",
		"--default",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("login add #3 failed: code=%d raw=%s", code, raw)
	}
	var addResp3 struct {
		Name    string `json:"name"`
		Default bool   `json:"default"`
		Active  string `json:"active"`
	}
	_ = json.Unmarshal(env.Data, &addResp3)
	if addResp3.Name != "zeta" || !addResp3.Default || addResp3.Active != "zeta" {
		t.Fatalf("unexpected add #3 data: %+v", addResp3)
	}

	// 4. List logins (via alias `logins ls`) and verify JSON schema + masked keys + TTY table.
	code, env, raw = runCLI(t, "", "logins", "ls")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("logins ls failed: code=%d raw=%s", code, raw)
	}
	if strings.Contains(raw, "wlp_alpha_key_1111") || strings.Contains(raw, "wlp_work_key_2222") {
		t.Fatalf("login list leaked raw API key: %s", raw)
	}
	var listResp struct {
		Active     string       `json:"active"`
		ConfigPath string       `json:"configPath"`
		Logins     []loginEntry `json:"logins"`
	}
	if err := json.Unmarshal(env.Data, &listResp); err != nil {
		t.Fatalf("unmarshal login list: %v", err)
	}
	if listResp.Active != "zeta" || listResp.ConfigPath != cfgPath || len(listResp.Logins) != 3 {
		t.Fatalf("unexpected login list: %+v", listResp)
	}
	var tableBuf bytes.Buffer
	renderLoginList(&tableBuf, listResp.Logins)
	tableStr := tableBuf.String()
	for _, token := range []string{"DEFAULT", "NAME", "URL", "KEY", "*", "work", "zeta", derivedA} {
		if !strings.Contains(tableStr, token) {
			t.Fatalf("TTY login table missing %q:\n%s", token, tableStr)
		}
	}

	// 5. Route requests using default, -l <name>, and --login <name>.
	code, env, raw = runCLI(t, "", "digest")
	if code != output.ExitOK || !env.OK || !strings.Contains(raw, `"total":22`) || gotAuthB != "Bearer wlp_zeta_key_3333" {
		t.Fatalf("default digest routing failed: code=%d authB=%q raw=%s", code, gotAuthB, raw)
	}

	code, env, raw = runCLI(t, "", "digest", "-l", derivedA)
	if code != output.ExitOK || !env.OK || !strings.Contains(raw, `"total":11`) || gotAuthA != "Bearer wlp_alpha_key_1111" {
		t.Fatalf("-l routing to srvA failed: code=%d authA=%q raw=%s", code, gotAuthA, raw)
	}

	code, env, raw = runCLI(t, "", "--login", "work", "digest")
	if code != output.ExitOK || !env.OK || !strings.Contains(raw, `"total":22`) || gotAuthB != "Bearer wlp_work_key_2222" {
		t.Fatalf("--login routing to work failed: code=%d authB=%q raw=%s", code, gotAuthB, raw)
	}

	// 6. Switch default via `wlp login default work` and inspect `wlp login status`.
	code, env, raw = runCLI(t, "", "login", "default", "work")
	if code != output.ExitOK || !env.OK || !strings.Contains(raw, `"active":"work"`) {
		t.Fatalf("login default failed: code=%d raw=%s", code, raw)
	}
	code, env, raw = runCLI(t, "", "login", "status")
	if code != output.ExitOK || !env.OK || !strings.Contains(raw, `"profile":"work"`) || !strings.Contains(raw, `"reachable":true`) {
		t.Fatalf("login status failed: code=%d raw=%s", code, raw)
	}

	// 7. Delete current default ("work"): default must fall back alphabetically to first remaining login.
	// Remaining are [derivedA ("127.0.0.1:..."), "zeta"]; "127.0.0.1:..." sorts before "zeta".
	code, env, raw = runCLI(t, "", "login", "delete", "work")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("login delete work failed: code=%d raw=%s", code, raw)
	}
	var delResp1 struct {
		Deleted    string   `json:"deleted"`
		WasDefault bool     `json:"wasDefault"`
		Active     string   `json:"active"`
		Remaining  []string `json:"remaining"`
	}
	_ = json.Unmarshal(env.Data, &delResp1)
	if delResp1.Deleted != "work" || !delResp1.WasDefault || delResp1.Active != derivedA || len(delResp1.Remaining) != 2 {
		t.Fatalf("unexpected delete #1 response: %+v", delResp1)
	}

	// 8. Delete non-default login via alias `rm`: default must stay unchanged.
	code, env, raw = runCLI(t, "", "login", "rm", "zeta")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("login rm zeta failed: code=%d raw=%s", code, raw)
	}
	var delResp2 struct {
		WasDefault bool   `json:"wasDefault"`
		Active     string `json:"active"`
	}
	_ = json.Unmarshal(env.Data, &delResp2)
	if delResp2.WasDefault || delResp2.Active != derivedA {
		t.Fatalf("unexpected delete #2 response: %+v", delResp2)
	}

	// 9. Delete last remaining login: default must be cleared to "".
	code, env, raw = runCLI(t, "", "login", "delete", derivedA)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("login delete last failed: code=%d raw=%s", code, raw)
	}
	var delResp3 struct {
		WasDefault bool     `json:"wasDefault"`
		Active     string   `json:"active"`
		Remaining  []string `json:"remaining"`
	}
	_ = json.Unmarshal(env.Data, &delResp3)
	if !delResp3.WasDefault || delResp3.Active != "" || len(delResp3.Remaining) != 0 {
		t.Fatalf("unexpected delete #3 response: %+v", delResp3)
	}

	// Confirm login list is empty and active is cleared.
	code, env, raw = runCLI(t, "", "login", "list")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("login list after clear failed: code=%d raw=%s", code, raw)
	}
	listResp = struct {
		Active     string       `json:"active"`
		ConfigPath string       `json:"configPath"`
		Logins     []loginEntry `json:"logins"`
	}{}
	_ = json.Unmarshal(env.Data, &listResp)
	if listResp.Active != "" || len(listResp.Logins) != 0 {
		t.Fatalf("expected empty logins after deleting all, got: %+v", listResp)
	}

	// Confirm unconfigured digest returns ExitAuth (3).
	code, env, raw = runCLI(t, "", "digest")
	if code != output.ExitAuth || env.OK {
		t.Fatalf("expected exit 3 after deleting all logins, got code=%d raw=%s", code, raw)
	}
}

func TestDryRunRejectedOnLocalCommands(t *testing.T) {
	cfgPath := isolateConfig(t)
	if err := config.Save(cfgPath, &config.FileConfig{
		ActiveProfile: "work",
		Profiles: map[string]config.Profile{
			"work": {URL: "https://work.example.com", APIKey: "wlp_work_1234"},
			"home": {URL: "https://home.example.com", APIKey: "wlp_home_5678"},
		},
	}); err != nil {
		t.Fatalf("seed config: %v", err)
	}

	cases := [][]string{
		{"login", "delete", "work", "--dry-run"},
		{"login", "default", "home", "--dry-run"},
		{"login", "list", "--dry-run"},
		{"config", "use", "home", "--dry-run"},
		{"schema", "--dry-run"},
		{"version", "--dry-run"},
	}
	for _, args := range cases {
		code, env, raw := runCLI(t, "", args...)
		if code != output.ExitUsage || env.OK {
			t.Fatalf("expected ExitUsage for %v, got code=%d raw=%s", args, code, raw)
		}
	}

	// Verify local config was NOT mutated
	cfg, exists, err := config.Load(cfgPath)
	if err != nil || !exists {
		t.Fatalf("reload config: exists=%v err=%v", exists, err)
	}
	if cfg.ActiveProfile != "work" || len(cfg.Profiles) != 2 {
		t.Fatalf("config was unexpectedly mutated during --dry-run: %+v", cfg)
	}
}

func TestLoginFlagPrecedenceAndUnknownError(t *testing.T) {
	cfgPath := isolateConfig(t)

	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"projects":[]}`))
	}))
	defer srv.Close()

	if err := config.Save(cfgPath, &config.FileConfig{
		ActiveProfile: "work",
		Profiles: map[string]config.Profile{
			"work": {URL: srv.URL, APIKey: "wlp_work_key_9999"},
		},
	}); err != nil {
		t.Fatalf("seed config: %v", err)
	}

	// Env vars point elsewhere, but explicit -l work must take precedence
	t.Setenv("WLP_URL", "http://127.0.0.1:1")
	t.Setenv("WLP_API_KEY", "wlp_env_wrong")

	code, env, raw := runCLI(t, "", "-l", "work", "project", "list")
	if code != output.ExitOK || !env.OK {
		t.Fatalf("expected -l work to override env, got code=%d raw=%s", code, raw)
	}
	if gotAuth != "Bearer wlp_work_key_9999" {
		t.Fatalf("expected work key, got %q", gotAuth)
	}

	// Unknown -l name must fail with usage error instead of falling back to env
	code, env, raw = runCLI(t, "", "-l", "typo", "project", "list")
	if code != output.ExitUsage || env.OK || !strings.Contains(raw, "typo") {
		t.Fatalf("expected ExitUsage for unknown login, got code=%d raw=%s", code, raw)
	}
}

func TestLoginAddVerifyBeforePersistAndNoVerify(t *testing.T) {
	cfgPath := isolateConfig(t)

	rejectSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"setupRequired":false,"authenticated":false,"authDisabled":false}`))
	}))
	defer rejectSrv.Close()

	// Rejected API key returns ExitAuth and does NOT write config file
	code, env, raw := runCLI(t, "", "login", "add", "--url", rejectSrv.URL, "--key", "wlp_bad_key", "--name", "bad")
	if code != output.ExitAuth || env.OK {
		t.Fatalf("expected ExitAuth on rejected key, got code=%d raw=%s", code, raw)
	}
	if cfg, exists, _ := config.Load(cfgPath); exists && len(cfg.Profiles) > 0 {
		t.Fatalf("config should not be saved on auth failure: %+v", cfg)
	}

	// --no-verify allows saving offline without server check
	code, env, raw = runCLI(t, "", "login", "add", "--url", rejectSrv.URL, "--key", "wlp_offline_key", "--name", "offline", "--no-verify")
	if code != output.ExitOK || !env.OK || !strings.Contains(raw, `"verified":false`) {
		t.Fatalf("expected --no-verify to succeed, got code=%d raw=%s", code, raw)
	}
	cfg, exists, err := config.Load(cfgPath)
	if err != nil || !exists || cfg.Profiles["offline"].APIKey != "wlp_offline_key" {
		t.Fatalf("expected offline login saved, got exists=%v err=%v cfg=%+v", exists, err, cfg)
	}
}

func TestAPIParamsCommaValuesAndTaskListOffset(t *testing.T) {
	isolateConfig(t)

	var gotBucket, gotCompact, gotLimit, gotOffset string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotBucket = r.URL.Query().Get("bucket")
		gotCompact = r.URL.Query().Get("compact")
		gotLimit = r.URL.Query().Get("limit")
		gotOffset = r.URL.Query().Get("offset")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"tasks": [
				{"id":"2","code":"T-002","projectId":"p1","title":"Two","bucket":"ready","type":"bug","priority":"P1","urgency":"soon","quadrant":"Q1"}
			],
			"total": 5,
			"hasMore": true,
			"tags": [],
			"epics": []
		}`))
	}))
	defer srv.Close()

	// 1. wlp api --params bucket=ready,in_progress does NOT split on comma inside value
	code, env, raw := runCLI(t, "",
		"api", "GET", "/api/tasks",
		"--params", "bucket=ready,in_progress",
		"--params", "compact=1",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("api --params failed: code=%d raw=%s", code, raw)
	}
	if gotBucket != "ready,in_progress" || gotCompact != "1" {
		t.Fatalf("expected bucket=ready,in_progress compact=1, got bucket=%q compact=%q", gotBucket, gotCompact)
	}

	// 2. wlp task list --limit 1 --offset 2 sends server-side limit & offset and preserves total/hasMore
	code, env, raw = runCLI(t, "",
		"task", "list",
		"--limit", "1",
		"--offset", "2",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("task list --offset failed: code=%d raw=%s", code, raw)
	}
	if gotLimit != "1" || gotOffset != "2" {
		t.Fatalf("expected limit=1 offset=2, got limit=%q offset=%q", gotLimit, gotOffset)
	}
	if !strings.Contains(raw, `"total":5`) || !strings.Contains(raw, `"hasMore":true`) {
		t.Fatalf("expected server total=5 and hasMore=true, got %s", raw)
	}
}

func TestOptimisticLockingEditMoveAndConflictMapping(t *testing.T) {
	isolateConfig(t)

	// 1. Schema documents --expected-updated-at on task.edit and task.move
	for _, cmd := range []string{"task.edit", "task.move"} {
		code, env, raw := runCLI(t, "", "schema", cmd)
		if code != output.ExitOK || !env.OK || !strings.Contains(raw, `"--expected-updated-at"`) {
			t.Fatalf("expected --expected-updated-at in schema %s, got code=%d raw=%s", cmd, code, raw)
		}
	}

	// 2. task edit with ONLY --expected-updated-at (no field flags) fails with ExitUsage
	code, env, raw := runCLI(t, "",
		"task", "edit", "T-010",
		"--expected-updated-at", "2026-01-01T00:00:00.000Z",
		"--url", "http://127.0.0.1:9999",
		"--key", "k1",
	)
	if code != output.ExitUsage || env.OK {
		t.Fatalf("expected ExitUsage when no editable fields provided, got code=%d raw=%s", code, raw)
	}

	// 3. task edit & task move send expectedUpdatedAt and map HTTP 409 / 429 cleanly
	var calls []string
	var lastPatchBody map[string]any
	mode := "ok"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPatch {
			lastPatchBody = nil
			_ = json.NewDecoder(r.Body).Decode(&lastPatchBody)
		}
		switch mode {
		case "conflict":
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{
				"error": "Task was modified by another client",
				"code": "CONFLICT_STALE_TASK",
				"currentTask": {"id":"10","code":"T-010","title":"Latest title","updatedAt":"2026-01-02T00:00:00.000Z"}
			}`))
		case "rate_limited":
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":"Too many requests"}`))
		default:
			if r.Method == http.MethodPost {
				w.WriteHeader(http.StatusCreated)
				_, _ = w.Write([]byte(`{"note":{"id":"n1","taskCode":"T-010","content":"ok","createdAt":"2026-01-02T00:00:00.001Z"},"taskUpdatedAt":"2026-01-02T00:00:00.001Z"}`))
				return
			}
			_, _ = w.Write([]byte(`{"task":{"id":"10","code":"T-010","title":"Updated","bucket":"in_progress","priority":"P0","urgency":"urgent","quadrant":"Q1","type":"feature","updatedAt":"2026-01-02T00:00:00.000Z"}}`))
		}
	}))
	defer srv.Close()

	// Matching task edit sends expectedUpdatedAt
	code, env, raw = runCLI(t, "",
		"task", "edit", "T-010",
		"--priority", "P0",
		"--expected-updated-at", "2026-01-01T00:00:00.000Z",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("task edit with --expected-updated-at failed: code=%d raw=%s", code, raw)
	}
	if lastPatchBody["expectedUpdatedAt"] != "2026-01-01T00:00:00.000Z" || lastPatchBody["priority"] != "P0" {
		t.Fatalf("unexpected edit PATCH payload: %#v", lastPatchBody)
	}

	// Matching task move sends expectedUpdatedAt and appends note
	calls = nil
	code, env, raw = runCLI(t, "",
		"task", "move", "T-010",
		"--bucket", "in_progress",
		"--note", "Started work",
		"--expected-updated-at", "2026-01-01T00:00:00.000Z",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("task move with --expected-updated-at failed: code=%d raw=%s", code, raw)
	}
	if lastPatchBody["expectedUpdatedAt"] != "2026-01-01T00:00:00.000Z" || len(calls) != 2 {
		t.Fatalf("expected PATCH + POST note with expectedUpdatedAt, calls=%v body=%#v", calls, lastPatchBody)
	}
	var movedWithNote struct {
		Task struct {
			UpdatedAt string `json:"updatedAt"`
		} `json:"task"`
	}
	if err := json.Unmarshal(env.Data, &movedWithNote); err != nil {
		t.Fatalf("unmarshal move with note data: %v", err)
	}
	if movedWithNote.Task.UpdatedAt != "2026-01-02T00:00:00.001Z" {
		t.Fatalf("expected post-note task.updatedAt=2026-01-02T00:00:00.001Z, got %q raw=%s", movedWithNote.Task.UpdatedAt, raw)
	}

	// HTTP 409 on task move maps to type="conflict", preserves code + currentTask, and does NOT call POST /notes
	mode = "conflict"
	calls = nil
	code, env, raw = runCLI(t, "",
		"task", "move", "T-010",
		"--bucket", "done",
		"--note", "Must not be sent on conflict",
		"--expected-updated-at", "2026-01-01T00:00:00.000Z",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitAPI || env.OK || env.Error == nil {
		t.Fatalf("expected ExitAPI on 409, got code=%d raw=%s", code, raw)
	}
	if env.Error.Type != "conflict" {
		t.Fatalf("expected error.type=conflict, got %q raw=%s", env.Error.Type, raw)
	}
	if env.Error.Details["code"] != "CONFLICT_STALE_TASK" {
		t.Fatalf("expected details.code=CONFLICT_STALE_TASK, got %#v", env.Error.Details)
	}
	if _, ok := env.Error.Details["currentTask"].(map[string]any); !ok {
		t.Fatalf("expected details.currentTask map, got %#v", env.Error.Details)
	}
	if len(calls) != 1 || calls[0] != "PATCH /api/tasks/T-010" {
		t.Fatalf("expected note POST to be skipped on 409 conflict, got calls=%v", calls)
	}

	// HTTP 429 maps to type="rate_limited"
	mode = "rate_limited"
	code, env, raw = runCLI(t, "",
		"task", "edit", "T-010",
		"--priority", "P1",
		"--url", srv.URL,
		"--key", "k1",
	)
	if code != output.ExitAPI || env.OK || env.Error == nil || env.Error.Type != "rate_limited" {
		t.Fatalf("expected rate_limited on 429, got code=%d raw=%s", code, raw)
	}
}

func runSuccess[T any](t *testing.T, stdin string, args ...string) T {
	t.Helper()
	code, env, raw := runCLI(t, stdin, args...)
	if code != output.ExitOK || !env.OK {
		t.Fatalf("%v failed with exit %d: %s", args, code, raw)
	}
	var result T
	if err := json.Unmarshal(env.Data, &result); err != nil {
		t.Fatalf("decode %v: %v, data=%s", args, err, env.Data)
	}
	return result
}

type taskExchange struct {
	route    string
	query    url.Values
	body     map[string]any
	status   int
	response string
}

type testTransport func(*http.Request) (*http.Response, error)

func (fn testTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return fn(r)
}

// Check the exact sequence of HTTP requests, including any legacy note POST.
func expectTaskRequests(t *testing.T, calls ...taskExchange) {
	t.Helper()
	isolateConfig(t)
	t.Setenv("WLP_URL", "https://tasks.example.com")
	previous := http.DefaultTransport
	t.Cleanup(func() {
		http.DefaultTransport = previous
		if len(calls) > 0 {
			t.Errorf("missing request: %s", calls[0].route)
		}
	})
	http.DefaultTransport = testTransport(func(r *http.Request) (*http.Response, error) {
		if r.Body != nil {
			defer r.Body.Close()
		}
		route := r.Method + " " + r.URL.Path
		if len(calls) == 0 {
			t.Errorf("unexpected request: %s", route)
			return nil, fmt.Errorf("unexpected request: %s", route)
		}
		want := calls[0]
		calls = calls[1:]
		if route != want.route || r.URL.Query().Encode() != want.query.Encode() {
			t.Errorf("got %s %v, want %s %v", route, r.URL.Query(), want.route, want.query)
		}
		var body map[string]any
		if r.Body != nil {
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode %s body: %v", route, err)
			}
		}
		if !reflect.DeepEqual(body, want.body) {
			t.Errorf("%s body = %#v, want %#v", route, body, want.body)
		}
		w := httptest.NewRecorder()
		w.Header().Set("Content-Type", "application/json")
		if want.status != 0 {
			w.WriteHeader(want.status)
		}
		w.WriteString(want.response)
		return w.Result(), nil
	})
}

func TestTaskEditIncrementalFlags(t *testing.T) {
	args := []string{
		"task", "edit", "T-010",
		"--add-tag", " cli,docs,cli ", "--add-tags", "docs,api",
		"--rm-tag", "old,stale", "--rm-tags", " old ",
		"--add-depends", "T-004,T-002", "--add-depends-on", "T-004, Review needed",
		"--rm-depends", "T-008,T-003", "--rm-depends-on", "T-008",
		"--add-ref", "Spec=https://example.com/a,b?q=1,2", "--add-refs", " Contact=mailto:team@example.com ",
		"--rm-ref", " Draft ", "--rm-refs", "https://example.com/old,link", "--rm-ref", "Draft",
		"--expected-updated-at", " 2026-01-01T00:00:00Z ",
	}
	want := map[string]any{
		"addTags":         []any{"cli", "docs", "api"},
		"removeTags":      []any{"old", "stale"},
		"addDependsOn":    []any{"T-004", "T-002", "Review needed"},
		"removeDependsOn": []any{"T-008", "T-003"},
		"addExternalRefs": []any{
			map[string]any{"label": "Spec", "url": "https://example.com/a,b?q=1,2"},
			map[string]any{"label": "Contact", "url": "mailto:team@example.com"},
		},
		"removeExternalRefs": []any{"Draft", "https://example.com/old,link"},
		"expectedUpdatedAt":  "2026-01-01T00:00:00Z",
	}
	expectTaskRequests(t, taskExchange{
		route: "PATCH /api/tasks/T-010", body: want,
		response: `{"task":{"code":"T-010","tags":["cli","docs","api"]}}`,
	})
	dr := runSuccess[client.DryRunRequest](t, "", append(args, "--dry-run")...)
	if !dr.DryRun || dr.Method != "PATCH" || !strings.HasSuffix(dr.URL, "/api/tasks/T-010") || !reflect.DeepEqual(dr.Body, want) {
		t.Fatalf("unexpected preview: %+v", dr)
	}
	resp := runSuccess[map[string]json.RawMessage](t, "", args...)
	if len(resp) != 1 || resp["task"] == nil || bytes.Contains(resp["task"], []byte(`"notes"`)) {
		t.Fatalf("expected task only, got %s", resp)
	}
}

func TestTaskPatchUsageErrors(t *testing.T) {
	isolateConfig(t)
	for _, flags := range [][]string{
		{"--tags", "a", "--add-tag", "b"},
		{"--tag", "", "--rm-tags", "b"},
		{"--depends", "T-002", "--add-depends", "T-003"},
		{"--depends-on", "", "--rm-depends-on", "T-003"},
		{"--ref", "a", "--add-ref", "b"},
		{"--ref", "", "--rm-ref", "a"},
		{"--add-tag", ""}, {"--rm-tag", " , "},
		{"--add-depends", ",,"}, {"--rm-depends", " "},
		{"--add-ref", ""}, {"--add-ref", "valid", "--add-ref", "  "},
		{"--add-ref", "=https://example.com"}, {"--add-ref", "bad=javascript:alert(1)"},
		{"--rm-ref", " "}, {"--rm-ref", "valid", "--rm-ref", ""},
	} {
		args := append([]string{"task", "edit", "T-001", "--priority", "P1"}, flags...)
		code, env, raw := runCLI(t, "", args...)
		if code != output.ExitUsage || env.Error == nil || env.Error.Type != "usage_error" {
			t.Errorf("expected usage error for %q, got %d: %s", flags, code, raw)
		}
	}
	for _, args := range [][]string{
		{"task", "edit", "T-001", "--note", "  "},
		{"task", "edit", "T-001", "--note", "-"},
		{"task", "move", "T-001", "--bucket", "done", "--note", ""},
	} {
		code, env, raw := runCLI(t, " \n", args...)
		if code != output.ExitUsage || env.Error == nil || env.Error.Message != "--note cannot be empty" {
			t.Errorf("expected empty note error for %q, got %d: %s", args, code, raw)
		}
	}
	code, env, raw := runCLI(t, "text", "task", "edit", "T-001", "--detail", "-", "--note", "-")
	if code != output.ExitUsage || env.Error == nil || env.Error.Message != "cannot read both --detail and --note from stdin" {
		t.Fatalf("expected conflicting stdin error, got %d: %s", code, raw)
	}
}

func TestTaskEditAndMoveWithNote(t *testing.T) {
	const note = `{"id":"n1","taskCode":"T-010","content":"Verified","createdAt":"2026-01-02T00:00:01Z"}`
	const atomicResponse = `{"task":{"code":"T-010","updatedAt":"2026-01-02T00:00:01Z"},"note":` + note + `}`
	const legacyResponse = `{"task":{"code":"T-010","updatedAt":"2026-01-02T00:00:00Z"}}`
	for _, tc := range []struct {
		command string
		args    []string
		body    map[string]any
	}{
		{
			command: "edit",
			args:    []string{"task", "edit", "T-010", "--note", "-"},
			body:    map[string]any{"note": "Verified"},
		},
		{
			command: "move",
			args: []string{
				"task", "move", "T-010", "--bucket", "done", "--next", "Archive",
				"--add-tag", "shipped,cli", "--rm-tag", "review",
				"--add-depends", "T-001", "--rm-depends", "T-002",
				"--add-ref", "MR=https://example.com/1,2", "--rm-ref", "Draft",
				"--note", " Verified ", "--expected-updated-at", "2026-01-01T00:00:00Z",
			},
			body: map[string]any{
				"bucket": "done", "nextAction": "Archive", "note": "Verified",
				"addTags": []any{"shipped", "cli"}, "removeTags": []any{"review"},
				"addDependsOn": []any{"T-001"}, "removeDependsOn": []any{"T-002"},
				"addExternalRefs":    []any{map[string]any{"label": "MR", "url": "https://example.com/1,2"}},
				"removeExternalRefs": []any{"Draft"}, "expectedUpdatedAt": "2026-01-01T00:00:00Z",
			},
		},
	} {
		const stdin = "  Verified\n"
		t.Run(tc.command+"/dry-run", func(t *testing.T) {
			expectTaskRequests(t)
			dr := runSuccess[client.DryRunRequest](t, stdin, append(tc.args, "--dry-run")...)
			if !dr.DryRun || dr.Method != "PATCH" || !strings.HasSuffix(dr.URL, "/api/tasks/T-010") || !reflect.DeepEqual(dr.Body, tc.body) {
				t.Fatalf("expected single PATCH preview, got %+v", dr)
			}
		})
		for _, mode := range []string{"atomic", "legacy"} {
			t.Run(tc.command+"/"+mode, func(t *testing.T) {
				patch := taskExchange{route: "PATCH /api/tasks/T-010", body: tc.body, response: atomicResponse}
				wantUpdated := "2026-01-02T00:00:01Z"
				if mode == "legacy" {
					patch.response = legacyResponse
					wantUpdated = "2026-01-02T00:00:02Z"
					expectTaskRequests(t, patch, taskExchange{
						route: "POST /api/tasks/T-010/notes", status: http.StatusCreated,
						body:     map[string]any{"content": "Verified"},
						response: `{"note":` + note + `,"taskUpdatedAt":"2026-01-02T00:00:02Z"}`,
					})
				} else {
					expectTaskRequests(t, patch)
				}
				resp := runSuccess[client.TaskResponse](t, stdin, tc.args...)
				if resp.Task.Code != "T-010" || resp.Task.UpdatedAt != wantUpdated || resp.Note == nil || resp.Note.ID != "n1" || resp.Note.Content != "Verified" {
					t.Fatalf("unexpected response: %+v", resp)
				}
			})
		}
	}
}

func TestTaskPatchNoteTTY(t *testing.T) {
	const response = `{"task":{"code":"T-010"},"note":{"id":"n1","taskCode":"T-010","content":"Verified"}}`
	expectTaskRequests(t,
		taskExchange{
			route: "PATCH /api/tasks/T-010", response: response,
			body: map[string]any{"detailMd": "# Plan\n", "externalRefs": []any{}, "addTags": []any{"cli"}, "note": "Verified"},
		},
		taskExchange{
			route: "PATCH /api/tasks/T-010", response: response,
			body: map[string]any{"bucket": "done", "note": "Verified"},
		},
	)
	for _, tc := range []struct {
		args   []string
		action string
	}{
		{[]string{"edit", "T-010", "--detail", "-", "--ref", "", "--add-tag", "cli", "--note", "Verified"}, "Updated"},
		{[]string{"move", "T-010", "--bucket", "done", "--note", "Verified"}, "Moved"},
	} {
		var out bytes.Buffer
		w := output.NewWriter(&out, &out, output.ModeAuto)
		w.IsTTY = true
		app := App{Stdin: strings.NewReader("# Plan\n")}
		if err := app.runTask(w, GlobalOptions{}, tc.args); err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(out.String(), tc.action+" T-010") || !strings.Contains(out.String(), "Note added to T-010") ||
			strings.Count(out.String(), "Verified") != 1 {
			t.Errorf("unexpected %s display:\n%s", tc.action, out.String())
		}
	}
}

func TestTaskEditNoteConflict(t *testing.T) {
	expectTaskRequests(t, taskExchange{
		route: "PATCH /api/tasks/T-010", status: http.StatusConflict,
		body:     map[string]any{"title": "Edited", "note": "Verified", "expectedUpdatedAt": "2026-01-01T00:00:00Z"},
		response: `{"error":"Stale task","code":"CONFLICT_STALE_TASK","currentTask":{"code":"T-010"}}`,
	})
	code, env, raw := runCLI(t, "", "task", "edit", "T-010", "--title", "Edited", "--note", "Verified",
		"--expected-updated-at", "2026-01-01T00:00:00Z")
	if code != output.ExitAPI || env.Error == nil || env.Error.Type != "conflict" || env.Error.Details["code"] != "CONFLICT_STALE_TASK" {
		t.Fatalf("expected stale task conflict, got %d: %s", code, raw)
	}
}

func TestTaskCommandSchemas(t *testing.T) {
	isolateConfig(t)
	incremental := []string{"add-tag", "rm-tag", "add-depends", "rm-depends", "add-ref", "rm-ref"}
	for _, command := range []string{"task.edit", "task.move", "task.get", "task.list"} {
		t.Run(command, func(t *testing.T) {
			result := runSuccess[struct{ Schema schema.CommandSchema }](t, "", "schema", command)
			spec := result.Schema
			if spec.Command != command || !spec.SupportsDryRun {
				t.Fatalf("unexpected schema: %+v", spec)
			}
			params := make(map[string]schema.ParamSpec)
			for _, p := range spec.Params {
				params[p.Name] = p
			}
			examples := strings.Join(spec.Examples, "\n")
			switch command {
			case "task.edit", "task.move":
				for _, name := range incremental {
					p := params[name]
					if p.Flag != "--"+name || !p.Repeatable || p.Required {
						t.Errorf("missing repeatable --%s: %+v", name, p)
					}
				}
				if params["note"].Flag != "--note" || !strings.Contains(spec.Endpoint, "PATCH /api/tasks/:code") || !strings.Contains(examples, "--note") {
					t.Errorf("missing PATCH note support: %+v", spec)
				}
			case "task.get":
				if p := params["code"]; !p.Positional || !p.Required || !p.Repeatable {
					t.Errorf("expected repeatable positional code: %+v", p)
				}
				for _, endpoint := range []string{"GET /api/tasks/:code", "GET /api/tasks/batch", "POST /api/tasks/batch"} {
					if !strings.Contains(spec.Endpoint, endpoint) {
						t.Errorf("missing %s in %s", endpoint, spec.Endpoint)
					}
				}
				if !strings.Contains(spec.CLI, "[code2 ...]") || !strings.Contains(examples, "T-001 T-002") {
					t.Errorf("missing batch syntax: %+v", spec)
				}
			case "task.list":
				if !params["codes"].Repeatable || params["codes"].Flag != "--codes" || params["include-detail"].Type != "boolean" ||
					!strings.Contains(examples, "--include-detail") {
					t.Errorf("missing detailed list flags: %+v", spec)
				}
			}
		})
	}
}

func TestTaskGetSingleAndBatch(t *testing.T) {
	const first = `{"task":{"code":"T-002","detailMd":"Second spec"},"notes":[{"id":"n","content":"Reviewed"}]}`
	const second = `{"task":{"code":"T-001","detailMd":"First spec"},"notes":[]}`
	const batch = `{"items":[` + first + `,` + second + `],"notFound":["T-999"]}`
	expectTaskRequests(t,
		taskExchange{route: "GET /api/tasks/T-002", response: first},
		taskExchange{route: "GET /api/tasks/batch", query: url.Values{"codes": {"T-002,T-001"}}, response: `{"items":[` + first + `,` + second + `]}`},
		taskExchange{route: "GET /api/tasks/batch", query: url.Values{"codes": {"T-002,T-999,T-001"}}, response: batch},
	)
	for _, args := range [][]string{{"task", "get"}, {"task", "get", ", ", " "}} {
		code, env, raw := runCLI(t, "", args...)
		if code != output.ExitUsage || env.Error == nil || env.Error.Message != "task code is required" {
			t.Fatalf("expected missing code error, got %d: %s", code, raw)
		}
	}
	dr := runSuccess[client.DryRunRequest](t, "", "task", "get", " T-002 ", "t-002,", "--dry-run")
	if dr.Method != "GET" || !strings.HasSuffix(dr.URL, "/api/tasks/T-002") {
		t.Fatalf("expected a single request after deduplication: %+v", dr)
	}
	single := runSuccess[client.TaskDetailResponse](t, "", "task", "get", "T-002")
	if single.Task.Code != "T-002" || len(single.Notes) != 1 || single.Notes[0].Content != "Reviewed" {
		t.Fatalf("unexpected single task: %+v", single)
	}
	pair := runSuccess[client.TaskBatchResponse](t, "", "task", "get", "T-002", "T-001")
	if len(pair.Items) != 2 || pair.NotFound == nil || len(pair.NotFound) != 0 {
		t.Fatalf("unexpected pair: %+v", pair)
	}
	mixed := runSuccess[client.TaskBatchResponse](t, "", "task", "get", " T-002,T-999, t-002 ,T-001 ", "T-001")
	if len(mixed.Items) != 2 || mixed.Items[0].Task.Code != "T-002" || mixed.Items[1].Task.Code != "T-001" ||
		!slices.Equal(mixed.NotFound, []string{"T-999"}) {
		t.Fatalf("unexpected batch order or missing codes: %+v", mixed)
	}
	var out bytes.Buffer
	renderTaskBatch(&out, mixed)
	parts := strings.Split(out.String(), "\n---\n")
	if len(parts) != 2 || !strings.Contains(parts[0], "Second spec") || !strings.Contains(parts[0], "Reviewed") ||
		!strings.Contains(parts[1], "First spec") || !strings.HasSuffix(parts[1], "Not found: T-999\n") {
		t.Fatalf("unexpected batch display:\n%s", out.String())
	}
}

func TestTaskGetBatchThresholdAndDryRun(t *testing.T) {
	codes := make([]string, 31)
	values := make([]any, len(codes))
	for i := range codes {
		codes[i] = fmt.Sprintf("T-%03d", i+1)
		values[i] = codes[i]
	}
	query := strings.Join(codes[:30], ",")
	body := map[string]any{"codes": values}
	expectTaskRequests(t,
		taskExchange{route: "GET /api/tasks/batch", query: url.Values{"codes": {query}}, response: `{"items":null,"notFound":null}`},
		taskExchange{route: "POST /api/tasks/batch", body: body, response: `{"items":[],"notFound":["T-031"]}`},
	)
	args := []string{"task", "get", query, "t-001"}
	get := runSuccess[client.DryRunRequest](t, "", append(args, "--dry-run")...)
	if !get.DryRun || get.Method != "GET" || !strings.Contains(get.URL, "/api/tasks/batch?") || get.Query["codes"] != query || get.Body != nil {
		t.Fatalf("unexpected GET preview: %+v", get)
	}
	empty := runSuccess[client.TaskBatchResponse](t, "", args...)
	if empty.Items == nil || empty.NotFound == nil || len(empty.Items) != 0 || len(empty.NotFound) != 0 {
		t.Fatalf("expected two empty arrays, got %#v", empty)
	}
	args = append(args, "T-031")
	post := runSuccess[client.DryRunRequest](t, "", append(args, "--dry-run")...)
	if !post.DryRun || post.Method != "POST" || !strings.HasSuffix(post.URL, "/api/tasks/batch") || len(post.Query) != 0 || !reflect.DeepEqual(post.Body, body) {
		t.Fatalf("unexpected POST preview: %+v", post)
	}
	resp := runSuccess[client.TaskBatchResponse](t, "", args...)
	if !slices.Equal(resp.NotFound, []string{"T-031"}) {
		t.Fatalf("unexpected POST response: %+v", resp)
	}
}

func TestTaskListCodesAndIncludeDetail(t *testing.T) {
	const route = "GET /api/tasks"
	const detailed = `{"tasks":[
		{"code":"T-024","detailMd":"First spec","notes":[{"content":"Checked"}]},
		{"code":"T-028","detailMd":"Second spec","notes":[{"content":"Approved"}]}
	],"total":4,"hasMore":true}`
	expectTaskRequests(t,
		taskExchange{route: route, query: url.Values{"codes": {"T-024,T-028"}, "includeDetail": {"1"}}, response: detailed},
		taskExchange{route: route, query: url.Values{"codes": {"T-024,T-028"}, "compact": {"1"}}, response: `{"tasks":[{"code":"T-024"}]}`},
		taskExchange{route: route, response: `{"tasks":[{"code":"T-024","detailMd":"First spec"}]}`},
	)
	resp := runSuccess[client.TaskListResponse](t, "", "task", "list", "--codes", "T-024,T-028", "--include-detail")
	if len(resp.Tasks) != 2 || resp.Tasks[0].DetailMd != "First spec" || len(resp.Tasks[0].Notes) != 1 ||
		resp.Tasks[0].Notes[0].Content != "Checked" || len(resp.Tasks[1].Notes) != 1 || resp.Tasks[1].Notes[0].Content != "Approved" {
		t.Fatalf("unexpected detailed list: %+v", resp)
	}
	var out bytes.Buffer
	renderTaskList(&out, resp, true)
	for _, text := range []string{"First spec", "Checked", "\n---\n", "Second spec", "Approved", "Showing 2 of 4"} {
		if !strings.Contains(out.String(), text) {
			t.Errorf("detailed display missing %q:\n%s", text, out.String())
		}
	}
	compact := runSuccess[json.RawMessage](t, "", "task", "list", "--code", " T-024 ", "--codes", "T-028,T-024")
	if bytes.Contains(compact, []byte(`"notes"`)) || bytes.Contains(compact, []byte(`"detailMd"`)) {
		t.Fatalf("unexpected compact fields: %s", compact)
	}
	full := runSuccess[client.TaskListResponse](t, "", "task", "list", "--full")
	if len(full.Tasks) != 1 || full.Tasks[0].DetailMd != "First spec" || full.Tasks[0].Notes != nil {
		t.Fatalf("unexpected --full response: %+v", full)
	}
	out.Reset()
	renderTaskList(&out, full, false)
	if !strings.Contains(out.String(), "BUCKET") || strings.Contains(out.String(), "First spec") {
		t.Fatalf("expected standard table:\n%s", out.String())
	}
}

func attachmentFile(t *testing.T) (string, []byte) {
	t.Helper()
	var buf bytes.Buffer
	img := image.NewGray(image.Rect(0, 0, 128, 64))
	if err := (&png.Encoder{CompressionLevel: png.NoCompression}).Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "screen.png")
	if err := os.WriteFile(path, buf.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	return path, buf.Bytes()
}

func mockAttachmentAPI(t *testing.T, handler http.HandlerFunc) {
	t.Helper()
	isolateConfig(t)
	t.Setenv("WLP_URL", "https://tasks.example.com")
	t.Setenv("WLP_API_KEY", "test-key")
	previous := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = previous })
	http.DefaultTransport = testTransport(func(r *http.Request) (*http.Response, error) {
		if r.Body != nil {
			defer r.Body.Close()
		}
		if r.Header.Get("Authorization") != "Bearer test-key" {
			t.Error("missing bearer authorization")
		}
		rec := httptest.NewRecorder()
		handler(rec, r)
		return rec.Result(), nil
	})
}

func TestTaskAttach(t *testing.T) {
	path, data := attachmentFile(t)
	t.Setenv("PATH", t.TempDir()) // Exercise the built-in encoder regardless of system cwebp.
	for _, tc := range []struct {
		name, filename, mime, encoder, note string
		args                                []string
	}{
		{"automatic", "screen.jpg", "image/jpeg", "stdlib-jpeg", "", nil},
		{"original", "capture.png", "image/png", "none", "Verified", []string{"--original", "--filename", "../capture.png", "--note", "-"}},
		{"rename", "画面.jpg", "image/jpeg", "stdlib-jpeg", "Preview", []string{"--filename", "画面.png", "--note", "Preview"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			mockAttachmentAPI(t, func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.Method != "POST" || r.URL.Path != "/api/tasks/T-010/attachments" || r.Header.Get("Accept") != "application/json" {
					t.Fatalf("unexpected upload request: %s %s, %v", r.Method, r.URL, r.Header)
				}
				if err := r.ParseMultipartForm(1 << 20); err != nil {
					t.Fatal(err)
				}
				defer r.MultipartForm.RemoveAll()
				file, header, err := r.FormFile("file")
				if err != nil {
					t.Fatal(err)
				}
				defer file.Close()
				got, err := io.ReadAll(file)
				if err != nil || len(got) == 0 || (tc.encoder == "none") != bytes.Equal(got, data) {
					t.Fatalf("incorrect file data: %d bytes, err=%v", len(got), err)
				}
				if header.Filename != tc.filename || header.Header.Get("Content-Type") != tc.mime ||
					http.DetectContentType(got) != tc.mime || r.FormValue("filename") != tc.filename {
					t.Errorf("unexpected file part: %+v, fields %v", header, r.MultipartForm.Value)
				}
				if r.FormValue("note") != tc.note || (tc.note == "") != (r.MultipartForm.Value["note"] == nil) {
					t.Errorf("unexpected note field: %+v", r.MultipartForm.Value)
				}
				var note *client.TaskNote
				if tc.note != "" {
					note = &client.TaskNote{ID: "note1", TaskCode: "T-010", Content: tc.note + "\n![stored](/api/attachments/att1)"}
				}
				w.WriteHeader(http.StatusCreated)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"attachment": client.TaskAttachment{ID: "att1", Filename: "stored", SizeBytes: int64(len(got)), URL: "/api/attachments/att1"},
					"note":       note, "taskUpdatedAt": "2026-01-01T00:00:00Z",
				})
			})
			args := append([]string{"task", "attach", "T-010", path}, tc.args...)
			raw := runSuccess[json.RawMessage](t, "  Verified\n", args...)
			var result struct {
				Attachment  client.TaskAttachment
				Compression compressionStats
				Markdown    string
				Note        *client.TaskNote
			}
			if err := json.Unmarshal(raw, &result); err != nil {
				t.Fatal(err)
			}
			stats := result.Compression
			if calls != 1 || result.Attachment.ID != "att1" || result.Markdown != "![stored](/api/attachments/att1)" ||
				stats.OriginalBytes != len(data) || int64(stats.FinalBytes) != result.Attachment.SizeBytes ||
				stats.Compressed != (tc.encoder != "none") || stats.Encoder != tc.encoder {
				t.Fatalf("unexpected upload result after %d requests: %s", calls, raw)
			}
			if tc.note == "" && bytes.Contains(raw, []byte(`"note"`)) ||
				tc.note != "" && (result.Note == nil || !strings.HasPrefix(result.Note.Content, tc.note)) {
				t.Fatalf("unexpected returned note: %s", raw)
			}
		})
	}
}

func TestAttachmentDryRuns(t *testing.T) {
	expectTaskRequests(t) // Any network traffic fails the test.
	t.Setenv("WLP_API_KEY", "test-key")
	t.Setenv("PATH", t.TempDir())
	path, data := attachmentFile(t)
	code, env, raw := runCLI(t, " From stdin\n", "task", "attach", "T-001", path, "--note", "-", "--dry-run", "--filename", "new.png")
	var preview struct {
		client.DryRunRequest
		Compression                 compressionStats
		Filename, ContentType, Note string
	}
	if code != 0 || !env.OK || json.Unmarshal(env.Data, &preview) != nil || !preview.DryRun ||
		preview.Method != "POST" || preview.URL != "https://tasks.example.com/api/tasks/T-001/attachments" ||
		preview.Headers["Authorization"] != "Bearer [REDACTED]" || preview.Headers["Content-Type"] != "multipart/form-data" ||
		preview.Filename != "new.jpg" || preview.ContentType != "image/jpeg" || preview.Note != "From stdin" ||
		preview.Compression.OriginalBytes != len(data) || !preview.Compression.Compressed || preview.Compression.FinalBytes >= len(data) ||
		preview.Body != nil || strings.Contains(raw, "test-key") || strings.Contains(raw, path) || len(raw) > 1024 {
		t.Fatalf("invalid upload preview: %s", raw)
	}
	dest := filepath.Join(t.TempDir(), "new.jpg")
	for _, tc := range []struct {
		args []string
		path string
	}{
		{[]string{"attachments", "list", "T-001"}, "/api/tasks/T-001/attachments"},
		{[]string{"attachment", "download", "att1", "--out", dest}, "/api/attachments/att1"},
	} {
		dr := runSuccess[client.DryRunRequest](t, "", append(tc.args, "--dry-run")...)
		if !dr.DryRun || dr.URL != "https://tasks.example.com"+tc.path || dr.Method != "GET" || dr.Headers["Authorization"] != "Bearer [REDACTED]" {
			t.Fatalf("invalid preview: %+v", dr)
		}
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatalf("dry-run wrote to %s", dest)
	}
}

func TestAttachmentUsageErrors(t *testing.T) {
	expectTaskRequests(t)
	path, _ := attachmentFile(t)
	dir := t.TempDir()
	empty, large, invalid := filepath.Join(dir, "empty"), filepath.Join(dir, "large"), filepath.Join(dir, "invalid.png")
	for _, name := range []string{empty, large, invalid} {
		if err := os.WriteFile(name, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Truncate(large, client.MaxAttachmentBytes+1); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(invalid, []byte("<svg/>"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"task", "attach", "T-001"}, {"task", "attach", "", path},
		{"task", "attach", "T-001", dir}, {"task", "attach", "T-001", empty},
		{"task", "attach", "T-001", large, "--original"}, {"task", "attach", "T-001", invalid, "--original"},
		{"task", "attach", "T-001", path, "--note", " \t "}, {"task", "attach", "T-001", path, "--note", "-"},
		{"task", "attach", "T-001", path, "--filename", ".."}, {"task", "attach", "T-001", path, "--filename", "a\r\nx.png"},
		{"attachment", "list"}, {"attachment", "download"}, {"attachment", "download", "a", "--out", ""},
		{"attachment", "download", "a", "-o", "first", "--out", "second"},
	} {
		code, env, raw := runCLI(t, "\n", args...)
		if code != output.ExitUsage || env.Error == nil || env.Error.Type != "usage_error" {
			t.Errorf("%v: expected usage error, got %d %s", args, code, raw)
		}
	}
}

func TestAttachmentListAndTaskDetail(t *testing.T) {
	const attachments = `"attachments":[{"id":"att1","taskCode":"T-001","filename":"result.webp","contentType":"image/webp","sizeBytes":245760,"storageDriver":"local","url":"/api/attachments/att1","createdAt":"2026-01-02T00:00:00Z"}]`
	expectTaskRequests(t,
		taskExchange{route: "GET /api/tasks/T-001/attachments", response: `{` + attachments + `}`},
		taskExchange{route: "GET /api/tasks/T-001", response: `{"task":{"code":"T-001"},"notes":[],` + attachments + `}`},
	)
	list := runSuccess[client.AttachmentsResponse](t, "", "attachments", "list", "T-001")
	detail := runSuccess[client.TaskDetailResponse](t, "", "task", "get", "T-001")
	if len(list.Attachments) != 1 || list.Attachments[0].TaskCode != "T-001" || !reflect.DeepEqual(list.Attachments, detail.Attachments) {
		t.Fatalf("attachment mismatch: %+v %+v", list, detail)
	}
	var out bytes.Buffer
	renderAttachmentList(&out, list.Attachments)
	for _, text := range []string{"ID", "FILENAME", "TYPE", "SIZE", "DRIVER", "URL", "CREATED", "att1", "result.webp", "image/webp", "240 KiB", "local", "/api/attachments/att1", "2026-01-02"} {
		if !strings.Contains(out.String(), text) {
			t.Errorf("missing %q from list:\n%s", text, out.String())
		}
	}
	out.Reset()
	renderTaskDetail(&out, detail)
	for _, text := range []string{"Attachments (1):", "att1", "result.webp", "240 KiB", "/api/attachments/att1"} {
		if !strings.Contains(out.String(), text) {
			t.Errorf("missing %q from task detail:\n%s", text, out.String())
		}
	}
	out.Reset()
	renderAttachmentUpload(&out, client.AttachmentUploadResponse{
		Attachment: list.Attachments[0], Note: &client.TaskNote{TaskCode: "T-001", Content: "Reproduced"},
	}, compressionStats{OriginalBytes: 3355443, FinalBytes: 245760, Compressed: true, Encoder: "cwebp"}, "![result.webp](/api/attachments/att1)")
	for _, text := range []string{"att1", "result.webp", "3.2 MiB -> 240 KiB via cwebp", "URL: /api/attachments/att1", "![result.webp](/api/attachments/att1)", "Note added to T-001", "Reproduced"} {
		if !strings.Contains(out.String(), text) {
			t.Errorf("missing %q from upload summary:\n%s", text, out.String())
		}
	}
}

func TestAttachmentDownload(t *testing.T) {
	dir := t.TempDir()
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(wd); err != nil {
			t.Error(err)
		}
	})
	_, data := attachmentFile(t)
	disposition := `inline; filename="fallback.png"; filename*=UTF-8''..%2F..%5C%E7%94%BB%E9%9D%A2.png`
	mockAttachmentAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/attachments/att1" || r.Header.Get("Accept") != "*/*" {
			t.Fatalf("unexpected download: %s %s %v", r.Method, r.URL, r.Header)
		}
		w.Header().Set("Content-Type", "image/png")
		if disposition != "" {
			w.Header().Set("Content-Disposition", disposition)
		}
		_, _ = w.Write(data)
	})
	download := func(want string, flags ...string) {
		t.Helper()
		args := append([]string{"attachment", "download", "att1"}, flags...)
		got := runSuccess[struct {
			ID, Path, ContentType string
			Bytes                 int
		}](t, "", args...)
		if got.ID != "att1" || got.Path != want || got.Bytes != len(data) || got.ContentType != "image/png" {
			t.Fatalf("unexpected download metadata: %+v", got)
		}
		if saved, err := os.ReadFile(want); err != nil || !bytes.Equal(data, saved) {
			t.Fatalf("incorrect download at %s: %v", want, err)
		}
	}
	download("画面.png")
	custom := filepath.Join(t.TempDir(), "user path.png")
	download(custom, "-o", custom)
	download("another.png", "--out", "another.png")
	for _, name := range []string{"画面.png", ".", "..", "folder/.."} {
		disposition = fmt.Sprintf("attachment; filename=%q", name)
		code, _, raw := runCLI(t, "", "attachment", "download", "att1")
		if code != output.ExitUsage {
			t.Errorf("accepted unsafe or existing filename %q: %s", name, raw)
		}
	}
	disposition = ""
	download("att1.png")
}

func TestAttachmentAPIErrors(t *testing.T) {
	path, _ := attachmentFile(t)
	dest := filepath.Join(t.TempDir(), "never-created.png")
	for _, tc := range []struct {
		status, code int
		kind         string
	}{
		{401, output.ExitAuth, "auth_error"}, {403, output.ExitAuth, "auth_error"},
		{400, output.ExitAPI, "validation_error"}, {404, output.ExitAPI, "not_found"},
		{409, output.ExitAPI, "conflict"}, {413, output.ExitAPI, "payload_too_large"}, {503, output.ExitAPI, "server_error"},
	} {
		t.Run(fmt.Sprint(tc.status), func(t *testing.T) {
			mockAttachmentAPI(t, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				io.WriteString(w, `{"error":"attachment rejected","code":"REJECTED"}`)
			})
			for _, args := range [][]string{
				{"task", "attach", "T-001", path, "--original"},
				{"attachment", "download", "att1", "-o", dest},
			} {
				code, env, raw := runCLI(t, "", args...)
				if code != tc.code || env.Error == nil || env.Error.Type != tc.kind || !strings.Contains(env.Error.Message, "attachment rejected") ||
					tc.code == output.ExitAPI && env.Error.Details["code"] != "REJECTED" {
					t.Errorf("%v: unexpected error %d %s", args, code, raw)
				}
			}
		})
	}
	mockAttachmentAPI(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(make([]byte, client.MaxAttachmentBytes+1))
	})
	code, env, raw := runCLI(t, "", "attachment", "download", "att1", "--out", dest)
	if code != output.ExitAPI || env.Error == nil || env.Error.Type != "response_too_large" {
		t.Fatalf("oversized download: %d %s", code, raw)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatalf("failed download created a file: %v", err)
	}
}

func TestAttachmentSchemas(t *testing.T) {
	isolateConfig(t)
	for _, tc := range []struct {
		command, risk, endpoint, params string
	}{
		{"task.attach", "write", "POST /api/tasks/:code/attachments", "code file --note --filename --original"},
		{"attachment.list", "read", "GET /api/tasks/:code/attachments", "code"},
		{"attachment.download", "read", "GET /api/attachments/:id", "id --out"},
	} {
		spec := runSuccess[struct{ Schema schema.CommandSchema }](t, "", "schema", tc.command).Schema
		if spec.Command != tc.command || spec.Risk != tc.risk || spec.Endpoint != tc.endpoint || !spec.SupportsDryRun || len(spec.Examples) == 0 {
			t.Fatalf("invalid schema: %+v", spec)
		}
		var params []string
		for _, p := range spec.Params {
			if p.Positional && p.Required {
				params = append(params, p.Name)
			} else {
				params = append(params, p.Flag)
			}
		}
		if strings.Join(params, " ") != tc.params {
			t.Errorf("unexpected params for %s: %v", tc.command, params)
		}
	}
	if _, ok := schema.Lookup("attachment.delete"); ok {
		t.Error("attachment deletion must not be advertised")
	}
}
