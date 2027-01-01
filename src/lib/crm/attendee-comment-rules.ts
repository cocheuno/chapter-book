/** Rules for comments and photos in the attendee app. Pure, shared by the server and the page. */

export const COMMENT_MAX = 1000;
export const PHOTOS_PER_COMMENT = 4;
/** The phone shrinks a picture to this size before sending it. */
export const PHOTO_MAX_BYTES = 350_000;
const PHOTO_MAX_SIDE = 2000;
/** Photos are kept in the chapter's database, which is small. */
export const PHOTOS_PER_EVENT = 600;
export const PHOTOS_PER_PERSON = 40;
export const COMMENTS_PER_HOUR = 30;
export const COMMENTS_A_PAGE = 30;
export const DESK_COMMENTS_A_PAGE = 200;

export type AppComment = {
  id: string;
  name: string;
  me: boolean;
  body: string;
  at: string;
  photos: { id: string; width: number; height: number }[];
  reported: boolean;
};

/** Trims, and keeps at most one blank line in a row. */
export function cleanComment(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The message to show, or null when the comment can be posted. */
export function commentProblem(
  comment: { body: string; photos: number },
  used: { lastHour: number; personPhotos: number; eventPhotos: number },
): string | null {
  if (!comment.body && comment.photos === 0) return "Write something or add a photo.";
  if (comment.body.length > COMMENT_MAX) return `Keep a comment under ${COMMENT_MAX} letters.`;
  if (comment.photos > PHOTOS_PER_COMMENT) return `Add up to ${PHOTOS_PER_COMMENT} photos to one comment.`;
  if (used.lastHour >= COMMENTS_PER_HOUR) return "You have posted a lot in the last hour. Please wait a little.";
  if (comment.photos > 0) {
    if (used.personPhotos + comment.photos > PHOTOS_PER_PERSON) {
      return `Each person can share ${PHOTOS_PER_PERSON} photos. Delete one of yours to add another.`;
    }
    if (used.eventPhotos + comment.photos > PHOTOS_PER_EVENT) {
      return "There is no room for more photos. You can still post without one.";
    }
  }
  return null;
}

/** Puts a fresh first page in front of the older comments already loaded. */
export function mergeLatest(shown: AppComment[], latest: AppComment[], latestHasMore: boolean): AppComment[] {
  const last = latest[latest.length - 1];
  if (!last || !latestHasMore) return latest;
  const at = shown.findIndex((comment) => comment.id === last.id);
  return at === -1 ? latest : [...latest, ...shown.slice(at + 1)];
}

/**
 * A JPEG with nothing but the picture: no place, time, phone model or comment text.
 * Null when it is not a whole JPEG, or is too large.
 */
export function cleanJpeg(bytes: Uint8Array): { bytes: Uint8Array; width: number; height: number } | null {
  if (bytes.length < 4 || bytes.length > PHOTO_MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const keep: Uint8Array[] = [bytes.subarray(0, 2)];
  let width = 0;
  let height = 0;
  let scanned = false;
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9) {
      if (!scanned || width < 1 || height < 1 || width > PHOTO_MAX_SIDE || height > PHOTO_MAX_SIDE) return null;
      keep.push(bytes.subarray(at, at + 2));
      const size = keep.reduce((sum, part) => sum + part.length, 0);
      const out = new Uint8Array(size);
      let to = 0;
      for (const part of keep) {
        out.set(part, to);
        to += part.length;
      }
      return { bytes: out, width, height };
    }
    if (at + 4 > bytes.length) return null;
    const length = bytes[at + 2] * 256 + bytes[at + 3];
    let end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) {
      if (length < 8) return null;
      height = bytes[at + 5] * 256 + bytes[at + 6];
      width = bytes[at + 7] * 256 + bytes[at + 8];
    }
    if (marker === 0xda) {
      scanned = true;
      // Picture data runs to the next real marker. 00 and D0 to D7 after FF belong to it.
      while (end + 1 < bytes.length) {
        const next = bytes[end + 1];
        if (bytes[end] === 0xff && next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) break;
        end += 1;
      }
    }
    // A plain JFIF or Adobe block says how to read the colors. Every other APP block, and COM, is about
    // the photo. Those two have a fixed size: a longer one holds a small copy of the picture.
    const named = (name: string) => name === String.fromCharCode(...bytes.subarray(at + 4, at + 4 + name.length));
    const colors =
      (marker === 0xe0 && length === 16 && named("JFIF\0")) || (marker === 0xee && length === 14 && named("Adobe"));
    const about = (marker >= 0xe0 && marker <= 0xef && !colors) || marker === 0xfe;
    if (!about) keep.push(bytes.subarray(at, end));
    at = end;
  }
  return null;
}
