import type { Bytes } from "./bytes";

/**
 * Gets a photo ready to encrypt. The server can't resize what it can't read, so this
 * does its job: at most 1920×1080, and drawn again, which drops the location and other
 * details cameras put in the file. GIFs go as they are, or they'd stop moving.
 */
const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1080;
const MAX_BYTES = 5 * 1024 * 1024;

export interface ReadyPhoto {
  bytes: Bytes;
  mime: string;
  w: number;
  h: number;
}

export async function preparePhoto(
  file: Blob,
  max: { w: number; h: number } = { w: MAX_WIDTH, h: MAX_HEIGHT },
): Promise<ReadyPhoto> {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("That photo can't be opened here. Try a JPEG or PNG");
  });
  try {
    if (file.type === "image/gif") {
      return check(await bytesOf(file), file.type, picture.width, picture.height);
    }
    const scale = Math.min(1, max.w / picture.width, max.h / picture.height);
    const w = Math.max(1, Math.round(picture.width * scale));
    const h = Math.max(1, Math.round(picture.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")!.drawImage(picture, 0, 0, w, h);
    // Safari can't write WebP and answers with a PNG, which is far larger than a JPEG
    let blob = await draw(canvas, "image/webp");
    if (blob?.type !== "image/webp") blob = await draw(canvas, "image/jpeg");
    if (!blob) throw new Error("That photo couldn't be prepared. Try again");
    return check(await bytesOf(blob), blob.type, w, h);
  } finally {
    picture.close();
  }
}

const draw = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85));

const bytesOf = async (blob: Blob): Promise<Bytes> => new Uint8Array(await blob.arrayBuffer());

const check = (bytes: Bytes, mime: string, w: number, h: number): ReadyPhoto => {
  // Encrypting adds nothing to the size
  if (bytes.length > MAX_BYTES) throw new Error("Photos can be up to 5 MB");
  return { bytes, mime, w, h };
};
