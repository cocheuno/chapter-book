import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMMENTS_PER_HOUR,
  COMMENT_MAX,
  PHOTOS_PER_COMMENT,
  PHOTOS_PER_EVENT,
  PHOTOS_PER_PERSON,
  PHOTO_MAX_BYTES,
  cleanComment,
  cleanJpeg,
  commentProblem,
  mergeLatest,
  type AppComment,
} from "./attendee-comment-rules.ts";

const none = { lastHour: 0, personPhotos: 0, eventPhotos: 0 };

describe("cleanComment", () => {
  it("trims and keeps one blank line", () => {
    assert.equal(cleanComment("  Hello  \r\n\r\n\r\n\r\nthere \n"), "Hello\n\nthere");
    assert.equal(cleanComment(" \n "), "");
  });
});

describe("commentProblem", () => {
  it("accepts text or a photo", () => {
    assert.equal(commentProblem({ body: "Hi", photos: 0 }, none), null);
    assert.equal(commentProblem({ body: "", photos: 1 }, none), null);
  });

  it("names each limit", () => {
    const refused = [
      commentProblem({ body: "", photos: 0 }, none),
      commentProblem({ body: "x".repeat(COMMENT_MAX + 1), photos: 0 }, none),
      commentProblem({ body: "", photos: PHOTOS_PER_COMMENT + 1 }, none),
      commentProblem({ body: "Hi", photos: 0 }, { ...none, lastHour: COMMENTS_PER_HOUR }),
      commentProblem({ body: "", photos: 1 }, { ...none, personPhotos: PHOTOS_PER_PERSON }),
      commentProblem({ body: "", photos: 1 }, { ...none, eventPhotos: PHOTOS_PER_EVENT }),
    ];
    assert.equal(new Set(refused).size, refused.length);
    for (const message of refused) assert.match(message ?? "", /^[A-Z].*\.$/);
  });

  it("still takes words when photos are full", () => {
    assert.equal(commentProblem({ body: "Hi", photos: 0 }, { ...none, eventPhotos: PHOTOS_PER_EVENT }), null);
  });
});

describe("mergeLatest", () => {
  const list = (ids: string) =>
    [...ids].map((id): AppComment => ({
      id,
      name: "",
      me: false,
      body: "",
      at: "",
      photos: [],
      reported: false,
    }));
  const ids = (comments: AppComment[]) => comments.map((comment) => comment.id).join("");

  it("adds new comments and keeps the older pages", () => {
    assert.equal(ids(mergeLatest(list("dcba"), list("edc"), true)), "edcba");
  });
  it("drops a comment that was removed", () => {
    assert.equal(ids(mergeLatest(list("dcba"), list("db"), true)), "dba");
    assert.equal(ids(mergeLatest(list("cba"), list("ca"), false)), "ca");
  });
  it("starts over when there is no overlap", () => {
    assert.equal(ids(mergeLatest(list("cba"), list("zyx"), true)), "zyx");
  });
});

describe("cleanJpeg", () => {
  const block = (marker: number, ...data: number[]) => [0xff, marker, 0, data.length + 2, ...data];
  const text = (value: string) => [...value].map((letter) => letter.charCodeAt(0));
  const size = (width: number, height: number) => block(0xc0, 8, height >> 8, height & 255, width >> 8, width & 255, 1);
  const start = [0xff, 0xd8];
  const end = [0xff, 0xd9];
  const jfif = block(0xe0, ...text("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0);
  const scan = [...block(0xda, 1), 1, 0xff, 0x00, 2, 0xff, 0xd0, 3];

  it("drops the place, the phone and anything after the picture", () => {
    const made = cleanJpeg(
      Uint8Array.from([
        ...start,
        ...jfif,
        ...block(0xe0, ...text("JFXX\0 small copy")),
        ...block(0xee, ...text("Adobe and a note")),
        ...block(0xe1, ...text("Exif GPS 43.07")),
        ...block(0xfe, ...text("note")),
        ...size(40, 30),
        ...scan,
        ...block(0xe1, ...text("late GPS")),
        ...end,
        ...text("hidden GPS"),
      ]),
    );
    assert.ok(made);
    assert.deepEqual([made.width, made.height], [40, 30]);
    assert.deepEqual([...made.bytes], [...start, ...jfif, ...size(40, 30), ...scan, ...end]);
  });

  it("refuses what is not a whole, small JPEG", () => {
    const good = [...start, ...size(40, 30), ...scan, ...end];
    assert.ok(cleanJpeg(Uint8Array.from(good)));
    const bad = [
      [],
      text("<html></html>"),
      good.slice(0, -2),
      [...start, ...end],
      [...start, ...scan, ...end],
      [...start, ...size(9000, 30), ...scan, ...end],
      [...start, 0xff, 0xe1, 0xff, 0xff, 1],
    ];
    for (const bytes of bad) assert.equal(cleanJpeg(Uint8Array.from(bytes)), null);
    assert.equal(cleanJpeg(new Uint8Array(PHOTO_MAX_BYTES + 1)), null);
  });
});
