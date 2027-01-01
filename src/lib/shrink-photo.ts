import { PHOTO_MAX_BYTES } from "@/lib/crm/attendee-comment-rules";

const SIDES = [1600, 1280, 1024];
const QUALITIES = [0.8, 0.65, 0.5];

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That file is not a picture this phone can read."));
    image.src = src;
  });
}

/** Browser only. Redraws a picture as a small JPEG, which also leaves out where and when it was taken. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  const src = URL.createObjectURL(file);
  try {
    const image = await load(src);
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const draw = canvas.getContext("2d");
      if (!draw) break;
      draw.fillStyle = "#fff";
      draw.fillRect(0, 0, canvas.width, canvas.height);
      draw.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of QUALITIES) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
      }
    }
    throw new Error("That photo could not be made small enough to send.");
  } finally {
    URL.revokeObjectURL(src);
  }
}

/** The bytes as base64, for a server function. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}
