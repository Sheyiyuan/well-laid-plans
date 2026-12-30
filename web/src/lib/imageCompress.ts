export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export function clipboardImage(data: DataTransfer): File | null {
  const file = Array.from(data.files).find((item) => item.type.startsWith("image/"));
  if (file) return file;
  const image = Array.from(data.items).find(
    (item) => item.kind === "file" && item.type.startsWith("image/")
  );
  return image?.getAsFile() ?? null;
}

function colorTableSize(packed: number): number {
  return packed & 0x80 ? 3 * (2 << (packed & 7)) : 0;
}

// Skip color tables and length-prefixed sub-blocks. A comma in compressed
// pixel data or an extension is not an image descriptor.
function isAnimatedGif(bytes: Uint8Array): boolean {
  let offset = 13 + colorTableSize(bytes[10]);
  let frames = 0;
  while (offset < bytes.length) {
    const block = bytes[offset++];
    if (block === 0x3b) return false;
    if (block === 0x2c) {
      if (++frames > 1) return true;
      offset += 9 + colorTableSize(bytes[offset + 8]);
      offset++; // LZW minimum code size
    } else if (block === 0x21) {
      offset++; // Extension label
    } else {
      return true; // Preserve the original when the stream cannot be parsed.
    }
    while (offset < bytes.length) {
      const length = bytes[offset++];
      if (!length) break;
      offset += length;
    }
  }
  return true;
}

function isAnimatedWebP(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunk = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    if (chunk === "ANIM" || chunk === "ANMF") return true;
    if (chunk === "VP8X" && (bytes[offset + 8] & 0x02)) return true;
    const size = view.getUint32(offset + 4, true);
    offset += 8 + size + (size & 1);
  }
  return false;
}

async function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch {
      // Some browsers support more formats via an image element.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = reject;
      image.src = url;
    });
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function compressImageForUpload(
  file: File,
  { maxEdge = 2560, quality = 0.85 }: { maxEdge?: number; quality?: number } = {}
): Promise<File> {
  if (file.type === "image/webp" && file.size <= 150 * 1024) return file;
  try {
    const header = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    const signature = String.fromCharCode(...header.subarray(0, 12));
    if (/^GIF8[79]a/.test(signature)) {
      // The first frame may extend beyond the header.
      const bytes = file.size > header.length
        ? new Uint8Array(await file.arrayBuffer())
        : header;
      if (isAnimatedGif(bytes)) return file;
    }
    if (
      signature.startsWith("RIFF") &&
      signature.endsWith("WEBP") &&
      isAnimatedWebP(header)
    ) {
      return file;
    }

    const image = await decode(file);
    const canvas = document.createElement("canvas");
    try {
      const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    } finally {
      if ("close" in image) image.close();
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", quality)
    );
    if (!blob || blob.type !== "image/webp" || !blob.size || blob.size >= file.size) {
      return file;
    }
    const name = file.name.replace(/\.[^.]*$/, "") || "image";
    return new File([blob], `${name}.webp`, { type: "image/webp" });
  } catch {
    // Uploading the original is still possible without a working canvas codec.
    return file;
  }
}
