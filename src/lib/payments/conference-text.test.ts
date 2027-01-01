import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConferenceItem } from "../crm/conference-page.ts";
import { conferenceLines, copyText, type ConferenceInfo } from "./conference-text.ts";

const item = (id: string, title: string, over: Partial<ConferenceItem> = {}) =>
  ({
    id,
    kind: "article",
    title,
    subtitle: null,
    summary: null,
    url: null,
    when_label: null,
    audience: null,
    featured: false,
    slug: null,
    body: null,
    ...over,
  }) as ConferenceItem;

const info: ConferenceInfo = {
  title: "Example Conference",
  isConference: true,
  subtitle: "A question",
  summary: "<section><p>First &amp; last.</p><p>Second.</p></section>",
  whenLabel: "April 16, 2027",
  location: "Example Center",
  pageUrl: "https://example.org/p/example",
  program: [item("b", "Lunch"), item("a", "On Stars", { subtitle: "Ann Speaker, Physicist" })],
  sessionFacts: {
    a: { startsAt: "2027-04-16T13:30:00Z", endsAt: "2027-04-16T14:30:00Z", kind: "talk" },
    b: { startsAt: "2027-04-16T17:00:00Z", endsAt: null, kind: "lunch" },
  },
  timeZone: "America/Chicago",
  speakers: [{ name: "Ann Speaker", role: "Physicist" }],
  details: [
    { id: "1", title: "Cost", body: null, prices: [{ id: "t", name: "General", price: "$100.00" }] },
    { id: "2", title: "Parking", body: "Use the ramp.", prices: [] },
  ],
};

describe("conferenceLines", () => {
  it("repeats the page in time order, without the price list", () => {
    assert.equal(
      conferenceLines(info).join("\n"),
      [
        "ABOUT THE CONFERENCE",
        "",
        "Example Conference",
        "",
        "A question",
        "",
        "First & last.",
        "Second.",
        "",
        "When: April 16, 2027",
        "Where: Example Center",
        "",
        "Program",
        "8:30 a.m. to 9:30 a.m.: On Stars, Ann Speaker, Physicist",
        "12:00 p.m.: Lunch",
        "",
        "Speakers",
        "Ann Speaker, Physicist",
        "",
        "Parking",
        "Use the ramp.",
        "",
        "Latest details: https://example.org/p/example",
      ].join("\n"),
    );
  });

  it("leaves out empty parts", () => {
    const lines = conferenceLines({
      ...info, subtitle: null, summary: null, whenLabel: null, location: null, pageUrl: null, program: [], speakers: [], details: [],
    });
    assert.deepEqual(lines, ["ABOUT THE CONFERENCE", "", "Example Conference"]);
  });
});

describe("copyText", () => {
  it("keeps paragraphs and web addresses", () => {
    assert.equal(copyText(" Plain\ntext "), "Plain\ntext");
    assert.equal(
      copyText('<section><p>See <a href="https://example.org/map">the map</a>.</p><ul><li>One</li></ul></section>'),
      "See the map (https://example.org/map).\nOne",
    );
    assert.equal(copyText(null), "");
  });
});
