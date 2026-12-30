package commands

import (
	"fmt"
	"io"
	"strings"

	"well-laid-plans/cli/internal/client"
	"well-laid-plans/cli/internal/output"
	"well-laid-plans/cli/internal/schema"
)

func renderLoginList(w io.Writer, entries []loginEntry) {
	if len(entries) == 0 {
		fmt.Fprintln(w, "No logins configured. Run 'wlp login add --url <url> --key <api_key>' to add one.")
		return
	}
	tbl := &output.Table{
		Headers: []string{"DEFAULT", "NAME", "URL", "KEY"},
	}
	for _, item := range entries {
		def := ""
		if item.Default {
			def = "*"
		}
		key := item.KeyPreview
		if key == "" {
			key = "(none)"
		}
		tbl.Rows = append(tbl.Rows, []string{
			def,
			item.Name,
			item.URL,
			key,
		})
	}
	tbl.Render(w)
}

func renderDigest(w io.Writer, d client.Digest) {
	fmt.Fprintf(w, "Digest (active tasks: %d, blocked: %d)\n", d.Total, d.BlockedCount)
	fmt.Fprintf(
		w,
		"Buckets:   in_progress=%d  ready=%d  watch=%d  needs_decision=%d  done=%d\n",
		d.Counts["in_progress"],
		d.Counts["ready"],
		d.Counts["watch"],
		d.Counts["needs_decision"],
		d.Counts["done"],
	)
	fmt.Fprintf(
		w,
		"Quadrants: Q1=%d  Q2=%d  Q3=%d  Q4=%d\n",
		d.Quadrants["Q1"],
		d.Quadrants["Q2"],
		d.Quadrants["Q3"],
		d.Quadrants["Q4"],
	)
	if d.Recommended != nil {
		r := d.Recommended
		fmt.Fprintf(w, "Next up:   %s [%s/%s/%s] %s\n", r.Code, r.Priority, r.Urgency, r.Quadrant, r.Title)
		if strings.TrimSpace(r.NextAction) != "" {
			fmt.Fprintf(w, "Action:    %s\n", r.NextAction)
		}
	} else {
		fmt.Fprintln(w, "Next up:   (no unblocked ready task)")
	}
}

func renderProjects(w io.Writer, projects []client.Project) {
	if len(projects) == 0 {
		fmt.Fprintln(w, "No projects found.")
		return
	}
	tbl := &output.Table{
		Headers: []string{"ID", "PREFIX", "NAME", "ACTIVE", "TOTAL", "COLOR"},
	}
	for _, p := range projects {
		tbl.Rows = append(tbl.Rows, []string{
			p.ID,
			p.Prefix,
			output.Truncate(p.Name, 36),
			fmt.Sprintf("%d", p.ActiveTaskCount),
			fmt.Sprintf("%d", p.TaskCount),
			p.Color,
		})
	}
	tbl.Render(w)
}

func renderProject(w io.Writer, p client.Project) {
	fmt.Fprintf(w, "Project %s (%s) created: %s [color=%s]\n", p.ID, p.Prefix, p.Name, p.Color)
}

func renderTaskList(w io.Writer, resp client.TaskListResponse, includeDetail bool) {
	if len(resp.Tasks) == 0 {
		fmt.Fprintln(w, "No tasks matched.")
		return
	}
	if includeDetail {
		for i, task := range resp.Tasks {
			renderTaskDetailItem(w, i, client.TaskDetailResponse{Task: task, Notes: task.Notes})
		}
	} else {
		renderTaskTable(w, resp.Tasks)
	}
	if resp.HasMore {
		fmt.Fprintf(w, "\nShowing %d of %d matched tasks.\n", len(resp.Tasks), resp.Total)
	}
}

func renderTaskTable(w io.Writer, tasks []client.Task) {
	tbl := &output.Table{
		Headers: []string{"CODE", "BUCKET", "PRI", "URG", "QUAD", "TYPE", "BLK", "TITLE", "NEXT"},
	}
	for _, t := range tasks {
		blk := "-"
		if t.IsBlocked {
			blk = "yes"
		}
		if t.ArchivedAt != nil && *t.ArchivedAt != "" {
			if blk == "yes" {
				blk = "yes/arc"
			} else {
				blk = "arc"
			}
		}
		tbl.Rows = append(tbl.Rows, []string{
			t.Code,
			t.Bucket,
			t.Priority,
			t.Urgency,
			t.Quadrant,
			t.Type,
			blk,
			output.Truncate(t.Title, 44),
			output.Truncate(t.NextAction, 32),
		})
	}
	tbl.Render(w)
}

func renderTaskSummary(w io.Writer, action string, t client.Task) {
	fmt.Fprintf(w, "%s %s [%s | %s/%s/%s | %s] %s\n", action, t.Code, t.Bucket, t.Priority, t.Urgency, t.Quadrant, t.Type, t.Title)
	if strings.TrimSpace(t.NextAction) != "" {
		fmt.Fprintf(w, "Next: %s\n", t.NextAction)
	}
	if t.ArchivedAt != nil && *t.ArchivedAt != "" {
		fmt.Fprintf(w, "ArchivedAt: %s\n", *t.ArchivedAt)
	}
}

func renderTaskBatch(w io.Writer, resp client.TaskBatchResponse) {
	for i, item := range resp.Items {
		renderTaskDetailItem(w, i, item)
	}
	if len(resp.NotFound) > 0 {
		fmt.Fprintf(w, "Not found: %s\n", strings.Join(resp.NotFound, ", "))
	}
}

func renderTaskDetailItem(w io.Writer, index int, detail client.TaskDetailResponse) {
	if index > 0 {
		fmt.Fprintln(w, "---")
	}
	renderTaskDetail(w, detail)
}

func renderTaskDetail(w io.Writer, detail client.TaskDetailResponse) {
	t := detail.Task
	fmt.Fprintf(w, "%s  %s\n", t.Code, t.Title)
	fmt.Fprintf(w, "Project:   %s\n", t.ProjectID)
	fmt.Fprintf(w, "Status:    %s (priority=%s urgency=%s quadrant=%s type=%s)\n", t.Bucket, t.Priority, t.Urgency, t.Quadrant, t.Type)
	if t.Epic != nil && *t.Epic != "" {
		fmt.Fprintf(w, "Epic:      %s\n", *t.Epic)
	}
	if len(t.Tags) > 0 {
		fmt.Fprintf(w, "Tags:      %s\n", strings.Join(t.Tags, ", "))
	}
	if len(t.DependsOn) > 0 {
		blockedStr := "resolved"
		if t.IsBlocked {
			blockedStr = "BLOCKED"
		}
		fmt.Fprintf(w, "DependsOn: %s (%s)\n", strings.Join(t.DependsOn, ", "), blockedStr)
	}
	if len(t.CancelledDeps) > 0 {
		fmt.Fprintf(w, "Cancelled: %s\n", strings.Join(t.CancelledDeps, ", "))
	}
	if len(t.ExternalRefs) > 0 {
		refs := make([]string, 0, len(t.ExternalRefs))
		for _, r := range t.ExternalRefs {
			if r.URL != "" {
				refs = append(refs, fmt.Sprintf("%s (%s)", r.Label, r.URL))
			} else {
				refs = append(refs, r.Label)
			}
		}
		fmt.Fprintf(w, "Refs:      %s\n", strings.Join(refs, "; "))
	}
	if strings.TrimSpace(t.NextAction) != "" {
		fmt.Fprintf(w, "Next:      %s\n", t.NextAction)
	}
	if t.ArchivedAt != nil && *t.ArchivedAt != "" {
		fmt.Fprintf(w, "Archived:  %s\n", *t.ArchivedAt)
	}
	fmt.Fprintf(w, "Updated:   %s\n", t.UpdatedAt)

	if strings.TrimSpace(t.DetailMd) != "" {
		fmt.Fprintln(w, "\nDetail:")
		fmt.Fprintln(w, t.DetailMd)
	}

	if len(detail.Notes) > 0 {
		fmt.Fprintf(w, "\nNotes (%d):\n", len(detail.Notes))
		for _, n := range detail.Notes {
			fmt.Fprintf(w, "  [%s] %s\n", n.CreatedAt, n.Content)
		}
	}
	if len(detail.Attachments) > 0 {
		fmt.Fprintf(w, "\nAttachments (%d):\n", len(detail.Attachments))
		for _, a := range detail.Attachments {
			fmt.Fprintf(w, "  %s  %s  %s  %s\n", a.ID, a.Filename, humanSize(a.SizeBytes), a.URL)
		}
	}
}

func humanSize(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MiB", float64(n)/(1<<20))
	case n >= 1024:
		return fmt.Sprintf("%.0f KiB", float64(n)/1024)
	default:
		return fmt.Sprintf("%d B", n)
	}
}

func renderAttachmentUpload(w io.Writer, resp client.AttachmentUploadResponse, stats compressionStats, markdown string) {
	a := resp.Attachment
	size := humanSize(int64(stats.FinalBytes))
	if stats.Compressed {
		size = fmt.Sprintf("%s -> %s via %s", humanSize(int64(stats.OriginalBytes)), size, stats.Encoder)
	}
	fmt.Fprintf(w, "Attached %s  %s  (%s)\nURL: %s\nMarkdown: %s\n", a.ID, a.Filename, size, a.URL, markdown)
	if resp.Note != nil {
		renderNote(w, *resp.Note)
	}
}

func renderAttachmentList(w io.Writer, attachments []client.TaskAttachment) {
	if len(attachments) == 0 {
		fmt.Fprintln(w, "No attachments found.")
		return
	}
	tbl := &output.Table{Headers: []string{"ID", "FILENAME", "TYPE", "SIZE", "DRIVER", "URL", "CREATED"}}
	for _, a := range attachments {
		tbl.Rows = append(tbl.Rows, []string{
			a.ID, a.Filename, a.ContentType, humanSize(a.SizeBytes), a.StorageDriver, a.URL, a.CreatedAt,
		})
	}
	tbl.Render(w)
}

func renderNote(w io.Writer, n client.TaskNote) {
	fmt.Fprintf(w, "Note added to %s [%s]: %s\n", n.TaskCode, n.CreatedAt, n.Content)
}

func renderSchemaList(w io.Writer, list []schema.CommandSummary) {
	tbl := &output.Table{
		Headers: []string{"COMMAND", "RISK", "DRY-RUN", "CLI", "SUMMARY"},
	}
	for _, c := range list {
		dr := "no"
		if c.SupportsDryRun {
			dr = "yes"
		}
		tbl.Rows = append(tbl.Rows, []string{
			c.Command,
			c.Risk,
			dr,
			c.CLI,
			output.Truncate(c.Summary, 64),
		})
	}
	tbl.Render(w)
}
