import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { qrPath } from "./ticket-qr.ts";

describe("qrPath", () => {
  it("draws a finder square in three corners", () => {
    const { path, size } = qrPath("https://book.example/events/e1/check-in?ticket=a1");
    assert.equal((size - 17) % 4, 0);
    for (const corner of ["M0 0h7v1h-7z", `M${size - 7} 0h7v1h-7z`, `M0 ${size - 1}h7v1h-7z`]) {
      assert.equal(path.includes(corner), true, corner);
    }
  });
});
