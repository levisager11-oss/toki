// Pictures in chats with friends (private chats, groups, parties). The browser makes a picture
// small, uploads it to the private bucket "chat-pictures" as <chat>/<player>/<random>.webp and
// sends the message "[picture:<name>:<width>x<height>]". Only the chat's members can load it, as
// long as its message exists (supabase/migrations/20270112090000_chat_pictures.sql).
// No database client at the top level: the server's push texts use messagePreview too.

/** Chats where pictures can be sent: only ones with friends, never the open rooms. */
export const PICTURE_CHATS = ["dm", "group", "party"] as const;
export const canSendPictures = (kind: string) => (PICTURE_CHATS as readonly string[]).includes(kind);

export const PICTURE_BUCKET = "chat-pictures";
/** Longest side of a sent picture, in pixels. */
export const PICTURE_SIDE = 1280;
/** Largest file the bucket takes (it refuses bigger ones). */
export const PICTURE_MAX_BYTES = 512 * 1024;

const PICTURE = /^\[picture:([0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(?:webp|jpg)):([0-9]{1,4})x([0-9]{1,4})\]$/;

export interface PictureRef {
  /** Its name in the bucket. */
  name: string;
  w: number;
  h: number;
}

/** A message that is a picture: its file and size. */
export function parsePicture(body: string): PictureRef | null {
  const m = PICTURE.exec(body.trim());
  if (!m) return null;
  const w = Number(m[2]);
  const h = Number(m[3]);
  return w > 0 && h > 0 ? { name: m[1], w, h } : null;
}

export const pictureMessage = (p: PictureRef) => `[picture:${p.name}:${p.w}x${p.h}]`;

/** What a message is, for a short preview (chat list, pop-up, push): a picture, a sticker, or text. */
export function messageKind(body: string): "picture" | "sticker" | "text" {
  const b = body.trim();
  if (PICTURE.test(b)) return "picture";
  if (/^\[sticker:[a-z0-9-]{1,20}\/[a-z0-9-]{1,20}\]$/.test(b)) return "sticker";
  return "text";
}

/** A message as a short preview: pictures and stickers as a word for them, text as it is. */
export function messagePreview(body: string, words: { picture: string; sticker: string }): string {
  const kind = messageKind(body);
  return kind === "text" ? body : words[kind];
}

/** Width and height that fit into maxSide, keeping the shape. Never larger than the picture. */
export function fitPicture(w: number, h: number, maxSide: number): { w: number; h: number } {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((res) => canvas.toBlob(res, type, quality));

export class PictureError extends Error {}

/**
 * The picture ready to send: at most PICTURE_SIDE pixels on its longest side and under
 * PICTURE_MAX_BYTES, as WebP (JPEG where the browser can't make WebP). It's always drawn anew,
 * so nothing a camera writes into a photo (like where it was taken) goes along. An animated GIF
 * becomes its first picture.
 */
export async function shrinkPicture(
  file: Blob,
  /** for other uses than chats: the sides to try, largest first, and the largest file */
  opts: { sides?: number[]; maxBytes?: number } = {},
): Promise<{ blob: Blob; w: number; h: number; ext: "webp" | "jpg" }> {
  const sides = opts.sides ?? [PICTURE_SIDE, 960, 640];
  const maxBytes = opts.maxBytes ?? PICTURE_MAX_BYTES;
  if (!file.type.startsWith("image/")) throw new PictureError("not a picture");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new PictureError("unreadable");
  }
  try {
    for (const side of sides) {
      const { w, h } = fitPicture(bitmap.width, bitmap.height, side);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new PictureError("no canvas");
      // See-through parts (PNG screenshots) on white, as JPEG has none.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, w, h);
      for (const quality of [0.82, 0.7]) {
        const webp = await toBlob(canvas, "image/webp", quality);
        if (webp?.type === "image/webp" && webp.size <= maxBytes) return { blob: webp, w, h, ext: "webp" };
        // Older Safari makes PNG when asked for WebP: JPEG then.
        const jpeg = webp?.type === "image/webp" ? null : await toBlob(canvas, "image/jpeg", quality);
        if (jpeg && jpeg.size <= maxBytes) return { blob: jpeg, w, h, ext: "jpg" };
      }
    }
  } finally {
    bitmap.close?.();
  }
  throw new PictureError("too big");
}
