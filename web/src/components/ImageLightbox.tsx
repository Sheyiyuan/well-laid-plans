import { Download, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { formatFileSize, useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const attachmentPath = /^\/api\/attachments\/[a-zA-Z0-9_-]+$/;

export function isSafeImageUrl(src: string) {
  if (attachmentPath.test(src)) return true;
  if (!/^https?:\/\//i.test(src)) return false;
  try {
    const url = new URL(src);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

interface ImageLightboxProps {
  src: string;
  alt?: string;
  filename?: string;
  sizeBytes?: number;
  thumbnailClassName?: string;
}

export function ImageLightbox({
  src,
  alt,
  filename,
  sizeBytes,
  thumbnailClassName,
}: ImageLightboxProps) {
  const { locale, t } = useI18n();
  if (!isSafeImageUrl(src)) return null;
  const caption = filename || alt || t("image.preview");
  const downloadUrl = attachmentPath.test(src) ? `${src}?download=1` : src;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          title={caption}
          aria-label={filename || alt ? t("image.open", { name: caption }) : caption}
          onDoubleClick={(event) => event.stopPropagation()}
          className="inline-flex max-w-full cursor-zoom-in rounded-md align-middle focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg-muted"
        >
          <img
            src={src}
            alt={alt ?? caption}
            loading="lazy"
            referrerPolicy="no-referrer"
            className={cn(
              "max-h-64 max-w-full cursor-zoom-in rounded-md border border-line bg-surface-secondary object-contain",
              thumbnailClassName
            )}
          />
        </button>
      </DialogTrigger>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        onDoubleClick={(event) => event.stopPropagation()}
        className="flex max-h-dvh w-fit max-w-[90vw] flex-col items-center gap-2 border-0 bg-transparent p-0 shadow-none"
      >
        <img
          src={src}
          alt={alt ?? caption}
          referrerPolicy="no-referrer"
          className="min-h-0 max-h-[85vh] max-w-[90vw] rounded-lg border border-line bg-surface-elevated object-contain shadow-[var(--wlp-shadow-md)]"
        />
        <div className="flex h-10 max-w-[90vw] shrink-0 items-center gap-2 rounded-lg border border-line bg-surface-elevated pl-3 pr-1.5">
          <DialogTitle className="truncate text-xs font-medium" title={caption}>
            {caption}
          </DialogTitle>
          {sizeBytes !== undefined && (
            <span className="shrink-0 text-xs text-fg-muted tabular-nums">
              {formatFileSize(sizeBytes, locale)}
            </span>
          )}
          <Button asChild variant="ghost" size="icon-sm" className="shrink-0">
            <a
              href={downloadUrl}
              download={filename || true}
              target="_blank"
              rel="noopener noreferrer"
              title={t("image.download")}
              aria-label={t("image.download")}
            >
              <Download className="h-4 w-4" />
            </a>
          </Button>
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              title={t("common.close")}
              aria-label={t("common.close")}
            >
              <X className="h-4 w-4" />
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
