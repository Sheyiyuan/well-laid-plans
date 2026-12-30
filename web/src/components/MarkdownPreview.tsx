import * as React from "react";
import { ImageLightbox, isSafeImageUrl } from "@/components/ImageLightbox";
import type { TaskAttachment } from "@/lib/types";
import { cn } from "@/lib/utils";

export function attachmentMarkdown(attachment: TaskAttachment): string {
  const alt = attachment.filename.replace(/[\r\n]/g, " ").replace(/[\\[\]]/g, "\\$&");
  return `![${alt}](${attachment.url})`;
}

function inlineNodes(
  text: string,
  attachments: TaskAttachment[],
  imagesOnly: boolean
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex = imagesOnly
    ? /!\[((?:\\.|[^\]\\\n])*)\]\(([^\s)]+)\)/g
    : /`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|!?\[((?:\\.|[^\]\\\n])*)\]\(([^\s)]+)\)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="rounded-md bg-code px-1.5 py-0.5 font-mono text-[12px] text-fg"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-fg">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("*")) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith("!") && isSafeImageUrl(match[2])) {
      const src = match[2];
      const attachment = attachments.find((item) => item.url === src);
      nodes.push(
        <ImageLightbox
          key={key++}
          src={src}
          alt={match[1].replace(/\\([\\[\]])/g, "$1")}
          filename={attachment?.filename}
          sizeBytes={attachment?.sizeBytes}
          thumbnailClassName={imagesOnly ? "max-h-32" : undefined}
        />
      );
    } else if (token.startsWith("[") && /^https?:\/\//i.test(match[2])) {
      nodes.push(
        <a
          key={key++}
          href={match[2]}
          target="_blank"
          rel="noreferrer noopener"
          className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg"
        >
          {match[1]}
        </a>
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function MarkdownPreview({
  content,
  className,
  attachments = [],
  imagesOnly = false,
}: {
  content: string;
  className?: string;
  attachments?: TaskAttachment[];
  imagesOnly?: boolean;
}) {
  const renderInline = (text: string) => inlineNodes(text, attachments, imagesOnly);
  if (imagesOnly) {
    return (
      <p className={cn("whitespace-pre-wrap break-words", className)}>
        {renderInline(content)}
      </p>
    );
  }
  const trimmed = content.trim();
  if (!trimmed) {
    return <div className={cn("h-16", className)} />;
  }

  const lines = trimmed.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <pre
          key={blockKey++}
          className="overflow-x-auto rounded-md border border-line bg-surface-secondary p-3 font-mono text-[12px] leading-relaxed text-fg-secondary"
        >
          <code>{codeLines.join("\n")}</code>
        </pre>
      );
      continue;
    }

    if (/^#{1,3}\s+/.test(line)) {
      const level = line.match(/^(#{1,3})/)?.[1].length ?? 1;
      const text = line.replace(/^#{1,3}\s+/, "");
      const headingCls =
        level === 1
          ? "text-[15px] font-semibold text-fg pt-1"
          : level === 2
            ? "text-[14px] font-semibold text-fg pt-0.5"
            : "text-[13px] font-semibold text-fg";
      blocks.push(
        <div key={blockKey++} className={headingCls}>
          {renderInline(text)}
        </div>
      );
      i++;
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      blocks.push(
        <hr key={blockKey++} className="my-2 border-line" />
      );
      i++;
      continue;
    }

    if (/^>(?:\s+|$)/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>(?:\s+|$)/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote
          key={blockKey++}
          className="border-l-2 border-line-strong pl-3 text-[13px] text-fg-muted"
        >
          {quoteLines.map((ql, idx) => (
            <div key={idx}>{renderInline(ql)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul
          key={blockKey++}
          className="list-disc space-y-1 pl-4 text-[13px] leading-relaxed text-fg"
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol
          key={blockKey++}
          className="list-decimal space-y-1 pl-4 text-[13px] leading-relaxed text-fg"
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>
      );
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,3}\s+|[-*]\s+|\d+\.\s+|>(?:\s+|$)|```|---+$)/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length === 0 && i < lines.length) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p
        key={blockKey++}
        className="text-[13px] leading-relaxed text-fg"
      >
        {paraLines.map((pl, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return <div className={cn("space-y-2.5", className)}>{blocks}</div>;
}
