import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { linkParts, moveDetail, publicDetails, ticketPrices, type DetailTicket } from "./event-detail-rules.ts";

const now = new Date("2027-01-10T18:00:00Z");

function ticket(over: Partial<DetailTicket>): DetailTicket {
  return {
    id: "t",
    name: "General",
    price_cents: 10000,
    active: true,
    needs_code: false,
    sales_start: null,
    sales_end: null,
    ...over,
  };
}

describe("ticketPrices", () => {
  it("shows the price, and Free for nothing", () => {
    assert.deepEqual(ticketPrices([ticket({}), ticket({ id: "s", name: "Student", price_cents: "0" })], now), [
      { id: "t", name: "General", price: "$100.00" },
      { id: "s", name: "Student", price: "Free" },
    ]);
  });

  it("leaves out tickets that are off, need a code, or are outside their sale dates", () => {
    const hidden = [
      ticket({ active: false }),
      ticket({ needs_code: true }),
      ticket({ sales_end: new Date("2027-01-01T00:00:00Z") }),
      ticket({ sales_start: "2027-02-01T00:00:00Z" }),
    ];
    assert.deepEqual(ticketPrices(hidden, now), []);
  });
});

describe("publicDetails", () => {
  it("keeps the order and leaves out entries with nothing under the heading", () => {
    const shown = publicDetails(
      [
        { id: "a", kind: "text", title: "Parking", body: " Ramp on Lake Street. " },
        { id: "b", kind: "text", title: "Meals", body: "  " },
        { id: "c", kind: "tickets", title: "Cost", body: null },
        { id: "d", kind: "text", title: "Hotels", body: null },
      ],
      [ticket({})],
      now,
    );
    assert.deepEqual(shown, [
      { id: "a", title: "Parking", body: "Ramp on Lake Street.", prices: [] },
      { id: "c", title: "Cost", body: null, prices: [{ id: "t", name: "General", price: "$100.00" }] },
    ]);
  });

  it("hides ticket prices when nothing is on sale, unless there is a note", () => {
    assert.deepEqual(publicDetails([{ id: "c", kind: "tickets", title: "Cost", body: null }], [], now), []);
    assert.equal(publicDetails([{ id: "c", kind: "tickets", title: "Cost", body: "Soon" }], [], now).length, 1);
  });
});

describe("moveDetail", () => {
  it("moves one step and stops at the ends", () => {
    assert.deepEqual(moveDetail(["a", "b", "c"], "c", "up"), ["a", "c", "b"]);
    assert.deepEqual(moveDetail(["a", "b", "c"], "a", "down"), ["b", "a", "c"]);
    assert.deepEqual(moveDetail(["a", "b"], "a", "up"), ["a", "b"]);
    assert.deepEqual(moveDetail(["a", "b"], "b", "down"), ["a", "b"]);
    assert.deepEqual(moveDetail(["a", "b"], "nope", "down"), ["a", "b"]);
  });
});

describe("linkParts", () => {
  it("links web addresses and leaves the punctuation after them alone", () => {
    assert.deepEqual(linkParts("Book at https://hotel.example/scs?x=1. Then call."), [
      { text: "Book at ", href: null },
      { text: "https://hotel.example/scs?x=1", href: "https://hotel.example/scs?x=1" },
      { text: ". Then call.", href: null },
    ]);
  });

  it("does not link other schemes or a bare scheme", () => {
    assert.deepEqual(linkParts("javascript:alert(1) https://"), [
      { text: "javascript:alert(1) https://", href: null },
    ]);
  });
});
