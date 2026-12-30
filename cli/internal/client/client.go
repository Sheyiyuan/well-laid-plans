package client

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"time"

	"well-laid-plans/cli/internal/output"
)

// Domain types mirroring Well-Laid Plans REST API contracts.

type HealthStatus struct {
	OK      bool   `json:"ok"`
	Runtime string `json:"runtime"`
}

type AuthStatus struct {
	SetupRequired bool   `json:"setupRequired"`
	Authenticated bool   `json:"authenticated"`
	AuthDisabled  bool   `json:"authDisabled"`
	Username      string `json:"username,omitempty"`
	AuthMethod    string `json:"authMethod,omitempty"`
}

type Project struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Prefix          string `json:"prefix"`
	Color           string `json:"color"`
	NextSeq         int    `json:"nextSeq"`
	ActiveTaskCount int    `json:"activeTaskCount"`
	TaskCount       int    `json:"taskCount"`
	CreatedAt       string `json:"createdAt,omitempty"`
}

type ExternalRef struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

type Task struct {
	ID            string        `json:"id"`
	Code          string        `json:"code"`
	ProjectID     string        `json:"projectId"`
	Title         string        `json:"title"`
	Bucket        string        `json:"bucket"`
	Type          string        `json:"type"`
	Priority      string        `json:"priority"`
	Urgency       string        `json:"urgency"`
	Quadrant      string        `json:"quadrant"`
	SortOrder     int           `json:"sortOrder"`
	Epic          *string       `json:"epic"`
	Tags          []string      `json:"tags"`
	DependsOn     []string      `json:"dependsOn"`
	CancelledDeps []string      `json:"cancelledDeps"`
	ExternalRefs  []ExternalRef `json:"externalRefs"`
	NextAction    string        `json:"nextAction"`
	DetailMd      string        `json:"detailMd,omitempty"`
	Notes         []TaskNote    `json:"notes,omitempty"`
	IsBlocked     bool          `json:"isBlocked"`
	CreatedAt     string        `json:"createdAt"`
	UpdatedAt     string        `json:"updatedAt"`
	CompletedAt   *string       `json:"completedAt"`
	ArchivedAt    *string       `json:"archivedAt"`
}

type TaskNote struct {
	ID        string `json:"id"`
	TaskCode  string `json:"taskCode"`
	Content   string `json:"content"`
	CreatedAt string `json:"createdAt"`
}

type TaskAttachment struct {
	ID            string `json:"id"`
	TaskCode      string `json:"taskCode"`
	Filename      string `json:"filename"`
	ContentType   string `json:"contentType"`
	SizeBytes     int64  `json:"sizeBytes"`
	StorageDriver string `json:"storageDriver"`
	URL           string `json:"url"`
	CreatedAt     string `json:"createdAt"`
}

type EpicSummary struct {
	Name  string `json:"name"`
	Total int    `json:"total"`
	Done  int    `json:"done"`
}

type Digest struct {
	Total        int            `json:"total"`
	Counts       map[string]int `json:"counts"`
	Quadrants    map[string]int `json:"quadrants"`
	Recommended  *Task          `json:"recommended"`
	BlockedCount int            `json:"blockedCount"`
	UpdatedAt    string         `json:"updatedAt"`
}

type ProjectsResponse struct {
	Projects []Project `json:"projects"`
}

type ProjectResponse struct {
	Project Project `json:"project"`
}

type DigestResponse struct {
	Digest Digest `json:"digest"`
}

type TaskListResponse struct {
	Tasks   []Task        `json:"tasks"`
	Total   int           `json:"total"`
	HasMore bool          `json:"hasMore"`
	Tags    []string      `json:"tags"`
	Epics   []EpicSummary `json:"epics"`
}

type TaskDetailResponse struct {
	Task        Task             `json:"task"`
	Notes       []TaskNote       `json:"notes"`
	Attachments []TaskAttachment `json:"attachments,omitempty"`
}

type AttachmentsResponse struct {
	Attachments []TaskAttachment `json:"attachments"`
}

type AttachmentUploadResponse struct {
	Attachment    TaskAttachment `json:"attachment"`
	Note          *TaskNote      `json:"note,omitempty"`
	TaskUpdatedAt string         `json:"taskUpdatedAt"`
}

type TaskBatchResponse struct {
	Items    []TaskDetailResponse `json:"items"`
	NotFound []string             `json:"notFound"`
}

type TaskResponse struct {
	Task Task      `json:"task"`
	Note *TaskNote `json:"note,omitempty"`
}

type NoteResponse struct {
	Note          TaskNote `json:"note"`
	TaskUpdatedAt string   `json:"taskUpdatedAt,omitempty"`
}

// DryRunRequest describes an HTTP request previewed under --dry-run.
type DryRunRequest struct {
	DryRun  bool              `json:"dryRun"`
	Method  string            `json:"method"`
	URL     string            `json:"url"`
	Query   map[string]string `json:"query,omitempty"`
	Headers map[string]string `json:"headers"`
	Body    any               `json:"body,omitempty"`
}

// Client talks to the Well-Laid Plans REST API.
type Client struct {
	BaseURL    string
	APIKey     string
	UserAgent  string
	HTTPClient *http.Client
}

// New creates an API client with standard timeout.
func New(baseURL, apiKey, userAgent string) *Client {
	if userAgent == "" {
		userAgent = "wlp-cli"
	}
	return &Client{
		BaseURL:   strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		APIKey:    strings.TrimSpace(apiKey),
		UserAgent: userAgent,
		HTTPClient: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

// BuildDryRun constructs a redacted request preview without performing network I/O.
func (c *Client) BuildDryRun(method, path string, query url.Values, body any) DryRunRequest {
	fullURL := c.buildURL(path, query)
	headers := map[string]string{
		"Accept": "application/json",
	}
	if body != nil {
		headers["Content-Type"] = "application/json"
	}
	if c.APIKey != "" {
		headers["Authorization"] = "Bearer [REDACTED]"
	}
	qMap := map[string]string{}
	for k, vals := range query {
		if len(vals) > 0 {
			qMap[k] = strings.Join(vals, ",")
		}
	}
	if len(qMap) == 0 {
		qMap = nil
	}
	return DryRunRequest{
		DryRun:  true,
		Method:  strings.ToUpper(method),
		URL:     fullURL,
		Query:   qMap,
		Headers: headers,
		Body:    body,
	}
}

func (c *Client) buildURL(path string, query url.Values) string {
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	full := c.BaseURL + path
	if len(query) > 0 {
		full += "?" + query.Encode()
	}
	return full
}

// Do executes an HTTP request and decodes the JSON response into out (if non-nil).
func (c *Client) Do(method, path string, query url.Values, body any, out any) *output.CLIError {
	var bodyReader io.Reader
	var contentType string
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return output.UsageError(fmt.Sprintf("failed to encode request body: %v", err), "")
		}
		bodyReader = bytes.NewReader(raw)
		contentType = "application/json"
	}
	return c.doJSON(method, c.buildURL(path, query), bodyReader, contentType, out)
}

// DoMultipart posts one file and optional text fields as a single request.
func (c *Client) DoMultipart(path string, fileField, filename, contentType string, fileData []byte, fields map[string]string, out any) *output.CLIError {
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", fmt.Sprintf("form-data; name=%q; filename=%q", fileField, filename))
	header.Set("Content-Type", contentType)
	part, err := writer.CreatePart(header)
	if err != nil {
		return output.UsageError(err.Error(), "")
	}
	if _, err := part.Write(fileData); err != nil {
		return output.UsageError(err.Error(), "")
	}
	for key, val := range fields {
		if err := writer.WriteField(key, val); err != nil {
			return output.UsageError(err.Error(), "")
		}
	}
	if err := writer.Close(); err != nil {
		return output.UsageError(err.Error(), "")
	}
	return c.doJSON("POST", c.buildURL(path, nil), &buf, writer.FormDataContentType(), out)
}

const MaxAttachmentBytes = 20 << 20

// DoDownload returns the suggested filename as metadata. Callers must sanitize it before use.
func (c *Client) DoDownload(path string) (data []byte, contentType string, filename string, err *output.CLIError) {
	data, headers, err := c.request("GET", c.buildURL(path, nil), nil, "", "*/*", MaxAttachmentBytes)
	if err != nil {
		return nil, "", "", err
	}
	_, params, _ := mime.ParseMediaType(headers.Get("Content-Disposition"))
	return data, headers.Get("Content-Type"), params["filename"], nil
}

func (c *Client) doJSON(method, fullURL string, body io.Reader, contentType string, out any) *output.CLIError {
	data, _, cliErr := c.request(method, fullURL, body, contentType, "application/json", 10<<20)
	if cliErr != nil || out == nil || len(bytes.TrimSpace(data)) == 0 {
		return cliErr
	}
	if err := json.Unmarshal(data, out); err != nil {
		return output.APIError(
			"decode_error",
			fmt.Sprintf("failed to decode server response: %v", err),
			"Verify that the configured URL points to a Well-Laid Plans server.",
			nil,
		)
	}
	return nil
}

func (c *Client) request(method, fullURL string, body io.Reader, contentType, accept string, limit int64) ([]byte, http.Header, *output.CLIError) {
	req, err := http.NewRequest(strings.ToUpper(method), fullURL, body)
	if err != nil {
		return nil, nil, output.UsageError(fmt.Sprintf("invalid request URL %q: %v", fullURL, err), "Check your configured server URL with 'wlp login status'.")
	}

	req.Header.Set("Accept", accept)
	req.Header.Set("User-Agent", c.UserAgent)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if c.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.APIKey)
	}

	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return nil, nil, output.APIError(
			"network_error",
			fmt.Sprintf("request failed: %v", err),
			"Verify the server is reachable and check your URL with 'wlp login status'.",
			nil,
		)
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, nil, output.APIError(
			"network_error",
			fmt.Sprintf("failed to read response body: %v", err),
			"",
			nil,
		)
	}

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		msg := extractServerError(respBytes, http.StatusText(resp.StatusCode))
		return nil, nil, output.AuthError(
			fmt.Sprintf("HTTP %d: %s", resp.StatusCode, msg),
			"Check your API key via 'wlp login status', 'wlp login add', or WLP_API_KEY.",
		)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, extra := extractServerErrorDetails(respBytes, http.StatusText(resp.StatusCode))
		errType := "api_error"
		hint := ""
		switch {
		case resp.StatusCode == http.StatusNotFound:
			errType = "not_found"
		case resp.StatusCode == http.StatusBadRequest:
			errType = "validation_error"
		case resp.StatusCode == http.StatusRequestEntityTooLarge:
			errType = "payload_too_large"
		case resp.StatusCode == http.StatusConflict:
			errType = "conflict"
			if extra != nil && extra["code"] == "CONFLICT_STALE_TASK" {
				hint = "Re-read the latest task state with 'wlp task get <code>' and retry with the updated --expected-updated-at."
			}
		case resp.StatusCode == http.StatusTooManyRequests:
			errType = "rate_limited"
		case resp.StatusCode >= 500:
			errType = "server_error"
		}
		details := map[string]any{"status": resp.StatusCode}
		for k, v := range extra {
			details[k] = v
		}
		return nil, nil, output.APIError(errType, fmt.Sprintf("HTTP %d: %s", resp.StatusCode, msg), hint, details)
	}

	if int64(len(respBytes)) > limit {
		return nil, nil, output.APIError("response_too_large", fmt.Sprintf("response exceeds %d MiB", limit>>20), "", nil)
	}
	return respBytes, resp.Header, nil
}

func extractServerError(body []byte, fallback string) string {
	msg, _ := extractServerErrorDetails(body, fallback)
	return msg
}

func extractServerErrorDetails(body []byte, fallback string) (string, map[string]any) {
	var parsed map[string]any
	if err := json.Unmarshal(body, &parsed); err == nil && parsed != nil {
		msg := fallback
		if e, ok := parsed["error"].(string); ok && strings.TrimSpace(e) != "" {
			msg = e
		}
		delete(parsed, "error")
		return msg, parsed
	}
	trimmed := strings.TrimSpace(string(body))
	if trimmed != "" && len(trimmed) < 300 {
		return trimmed, nil
	}
	return fallback, nil
}
