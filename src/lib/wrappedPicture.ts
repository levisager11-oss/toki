// "Save as picture": the summary card of a Toki Wrapped as a 1080 x 1920 picture (a phone's
// story format), drawn in the browser. Nothing is uploaded.
import { coverFor, drawCover } from "../pixel/scenes";
import { renderWrappedScene } from "../pixel/wrapped";
import type { WrappedCardData, WrappedGame } from "./wrapped";

export const PICTURE_W = 1080, PICTURE_H = 1920;
const PX = '"Silkscreen", ui-monospace, monospace';
const UI = '"Schibsted Grotesk", system-ui, sans-serif';

/** What the picture says: the same words the card on screen shows. */
export interface PictureTexts {
  name: string;
  period: string;
  who: string;
  title: string;
  rows: [string, string][];
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Without this a picture from another address would lock the canvas (no saving).
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image"));
    // A picture that never arrives doesn't hold the drawing up.
    setTimeout(() => reject(new Error("image")), 6000);
    img.src = src;
  });
}

/** The top game's picture; its pixel cover if it has none or the picture can't be used. */
async function gameArt(game: WrappedGame): Promise<CanvasImageSource> {
  if (game.image) {
    try {
      return await loadImage(game.image);
    } catch {
      // falls through to the pixel cover
    }
  }
  const c = document.createElement("canvas");
  drawCover(c, coverFor(game.slug, game.cover), game.slug, 160, 80);
  return c;
}

/** Shrinks the font until the text fits `max`; returns the size used. */
function fit(ctx: CanvasRenderingContext2D, text: string, family: string, weight: number, size: number, max: number): number {
  let s = size;
  for (; s > 12; s -= 2) {
    ctx.font = `${weight} ${s}px ${family}`;
    if (ctx.measureText(text).width <= max) break;
  }
  return s;
}

/** Cuts a text that is still too wide, with "…". */
function clip(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

/** Breaks a text into at most two lines that fit `max`. */
function twoLines(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  if (ctx.measureText(text).width <= max) return [text];
  const words = text.split(" ");
  for (let n = words.length - 1; n > 0; n--) {
    const a = words.slice(0, n).join(" ");
    if (ctx.measureText(a).width <= max) return [a, clip(ctx, words.slice(n).join(" "), max)];
  }
  return [clip(ctx, text, max)];
}

function shadowText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, off: number) {
  ctx.fillStyle = "#0b0d10";
  ctx.fillText(text, x + off, y + off);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

export async function drawWrappedPicture(card: WrappedCardData, texts: PictureTexts): Promise<HTMLCanvasElement> {
  // The fonts are Toki's own files; a picture drawn before they loaded would use the wrong ones.
  await Promise.all([`400 40px ${PX}`, `600 40px ${UI}`, `800 40px ${UI}`].map((f) => document.fonts?.load(f).catch(() => [])));
  const top = card.top[0];
  const art = top ? await gameArt(top) : null;

  const canvas = document.createElement("canvas");
  canvas.width = PICTURE_W;
  canvas.height = PICTURE_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");

  // The night sky behind the card, in big pixels.
  const CELL = 18;
  renderWrappedScene((x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(x * CELL, y * CELL, w * CELL, h * CELL);
  }, "night", PICTURE_W / CELL, Math.ceil(PICTURE_H / CELL));

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "center";
  ctx.font = `400 50px ${PX}`;
  shadowText(ctx, texts.name.toUpperCase(), PICTURE_W / 2, 190, "#ffffff", 5);
  const big = texts.period.toUpperCase();
  const bigSize = fit(ctx, big, PX, 400, 150, PICTURE_W - 160);
  shadowText(ctx, big, PICTURE_W / 2, 215 + bigSize, "#ffd23f", Math.max(5, Math.round(bigSize / 15)));

  // The card: measured first, so the frame fits what is on it.
  const W = 800, PAD = 40, FRAME = 14, IN = W - 2 * (FRAME + PAD);
  // A game's own picture is shown whole (they are 4:3), a pixel cover is twice as wide as high. The game's name stands on a plate below.
  const artH = Math.round(art instanceof HTMLImageElement ? (IN * 3) / 4 : IN / 2), plateH = top ? 56 : 0;
  ctx.font = `400 64px ${PX}`;
  const titleSize = fit(ctx, texts.title.toUpperCase(), PX, 400, 64, IN);
  const titleLines = titleSize < 44 ? ((ctx.font = `400 48px ${PX}`), twoLines(ctx, texts.title.toUpperCase(), IN)) : [texts.title.toUpperCase()];
  const titleLH = titleSize < 44 ? 54 : titleSize + 6;
  const ROW = 62, rest = card.top.slice(1);
  const H = 2 * (FRAME + PAD) + 44 + 22 + artH + plateH + 30 + 40 + titleLines.length * titleLH + 26 + texts.rows.length * ROW + (rest.length ? 22 + rest.length * 46 : 0) + 48;
  // A card too tall for the picture is made a little smaller as a whole.
  const ROOM = 1320, k = Math.min(1, ROOM / H);
  const X = (PICTURE_W - W) / 2, Y = Math.round(430 + (1300 - H) / 2 + (k < 1 ? (ROOM - 1300) / 2 : 0));

  ctx.save();
  ctx.translate(PICTURE_W / 2, Y + H / 2);
  ctx.rotate((-2 * Math.PI) / 180);
  ctx.scale(k, k);
  ctx.translate(-PICTURE_W / 2, -(Y + H / 2));
  ctx.fillStyle = "rgba(0, 0, 0, .55)";
  ctx.fillRect(X + 18, Y + 18, W, H);
  ctx.fillStyle = "#ffd23f";
  ctx.fillRect(X, Y, W, H);
  ctx.fillStyle = "#16191d";
  ctx.fillRect(X + FRAME, Y + FRAME, W - 2 * FRAME, H - 2 * FRAME);

  const L = X + FRAME + PAD, R = L + IN;
  let y = Y + FRAME + PAD;
  ctx.textAlign = "left";
  ctx.font = `400 28px ${PX}`;
  ctx.fillStyle = "#f4f6f8";
  ctx.fillText(texts.name.toUpperCase(), L, y + 30);
  ctx.textAlign = "right";
  ctx.fillStyle = "#ffd23f";
  ctx.fillText(clip(ctx, big, IN - ctx.measureText(texts.name.toUpperCase()).width - 24), R, y + 30);
  y += 44 + 22;

  // The number 1 game's picture in its window.
  ctx.fillStyle = "#f4f6f8";
  ctx.fillRect(L, y, IN, artH + plateH);
  const ax = L + 5, ay = y + 5, aw = IN - 10, ah = artH - 10;
  ctx.save();
  ctx.beginPath();
  ctx.rect(ax, ay, aw, ah);
  ctx.clip();
  if (art) {
    const sw = (art as HTMLImageElement).naturalWidth || (art as HTMLCanvasElement).width, sh = (art as HTMLImageElement).naturalHeight || (art as HTMLCanvasElement).height;
    const scale = Math.max(aw / sw, ah / sh);
    ctx.imageSmoothingEnabled = !(art instanceof HTMLCanvasElement);
    ctx.drawImage(art, ax + (aw - sw * scale) / 2, ay + (ah - sh * scale) / 2, sw * scale, sh * scale);
    ctx.imageSmoothingEnabled = true;
  } else {
    const c = 10;
    renderWrappedScene((px, py, pw, ph, col) => {
      ctx.fillStyle = col;
      ctx.fillRect(ax + px * c, ay + py * c, pw * c, ph * c);
    }, "night", Math.ceil(aw / c), Math.ceil(ah / c));
  }
  ctx.restore();
  if (top) {
    const py = ay + ah + 5;
    ctx.fillStyle = "#ffd23f";
    ctx.fillRect(ax, py, aw, plateH - 5);
    ctx.textAlign = "left";
    ctx.fillStyle = "#101317";
    ctx.font = `400 26px ${PX}`;
    ctx.fillText("#1", ax + 16, py + 36);
    ctx.font = `800 34px ${UI}`;
    ctx.fillText(clip(ctx, top.title, aw - 96), ax + 76, py + 38);
  }
  y += artH + plateH + 30;

  ctx.textAlign = "left";
  ctx.font = `600 32px ${UI}`;
  ctx.fillStyle = "#a9b3be";
  ctx.fillText(clip(ctx, texts.who, IN), L, y + 28);
  y += 40;
  ctx.fillStyle = "#b8ffe8";
  ctx.font = `400 ${titleLines.length > 1 || titleSize < 44 ? 48 : titleSize}px ${PX}`;
  for (const line of titleLines) {
    y += titleLH;
    ctx.fillText(line, L, y - 8);
  }
  y += 26;

  ctx.fillStyle = "#2c323a";
  ctx.fillRect(L, y - 3, IN, 3);
  for (const [k, v] of texts.rows) {
    ctx.textAlign = "left";
    ctx.font = `600 30px ${UI}`;
    ctx.fillStyle = "#a9b3be";
    ctx.fillText(k, L, y + 41);
    ctx.textAlign = "right";
    ctx.font = `800 34px ${UI}`;
    ctx.fillStyle = "#f4f6f8";
    ctx.fillText(v, R, y + 42);
    ctx.fillStyle = "#2c323a";
    ctx.fillRect(L, y + ROW - 2, IN, 2);
    y += ROW;
  }
  if (rest.length) {
    y += 22;
    rest.forEach((g, n) => {
      ctx.textAlign = "left";
      ctx.font = `400 24px ${PX}`;
      ctx.fillStyle = "#ffd23f";
      ctx.fillText(`#${n + 2}`, L, y + 32);
      ctx.font = `600 32px ${UI}`;
      ctx.fillStyle = "#f4f6f8";
      ctx.fillText(clip(ctx, g.title, IN - 64), L + 64, y + 33);
      y += 46;
    });
  }
  ctx.textAlign = "left";
  ctx.font = `400 22px ${PX}`;
  ctx.fillStyle = "#7d8793";
  ctx.fillText("PLAYTOKI.APP", L, Y + H - FRAME - PAD + 4);
  ctx.restore();

  ctx.textAlign = "center";
  ctx.font = `400 34px ${PX}`;
  shadowText(ctx, "PLAYTOKI.APP", PICTURE_W / 2, PICTURE_H - 90, "#ffffff", 4);
  return canvas;
}

/**
 * Hands the picture to the phone's share sheet (save, send), or downloads it where there is
 * none. "shared", "saved", or "cancelled" when the player closed the share sheet.
 */
export async function saveWrappedPicture(card: WrappedCardData, texts: PictureTexts, fileName: string): Promise<"shared" | "saved" | "cancelled"> {
  const canvas = await drawWrappedPicture(card, texts);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("picture");
  const file = new File([blob], fileName, { type: "image/png" });
  // Only where sharing is the normal way to save a picture (phones and tablets).
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return "shared";
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return "cancelled";
      // sharing isn't allowed here after all: download instead
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "saved";
}
