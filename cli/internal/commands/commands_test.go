package commands

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"well-laid-plans/cli/internal/config"
	"well-laid-plans/cli/internal/output"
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
