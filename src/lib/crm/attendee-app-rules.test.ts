import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ABOUT_MAX,
  appAccess,
  appDays,
  appManifest,
  cleanProfile,
  mapHref,
  mapUrlProblem,
  readSaved,
  searchPeople,
  ticketUrl,
  toggleSaved,
} from "./attendee-app-rules.ts";
import type { ConferenceItem, SessionFacts } from "./conference-page.ts";

describe("appAccess", () => {
  const attendee = { cancelled: false, status: "paid", holdLapsed: false, isMinor: false };

  it("gives a registered adult a ticket and the people list", () => {
    assert.deepEqual(appAccess(attendee), { ticket: "valid", people: true });
    assert.deepEqual(appAccess({ ...attendee, status: "free" }), { ticket: "valid", people: true });
  });

  it("keeps minors out of the people list", () => {
    assert.deepEqual(appAccess({ ...attendee, isMinor: true }), { ticket: "valid", people: false });
  });

  it("shows no ticket and no people before payment", () => {
    assert.deepEqual(appAccess({ ...attendee, status: "pending" }), { ticket: "awaiting_payment", people: false });
  });

  it("opens nothing for a cancelled, refunded, expired or lapsed place", () => {
    assert.equal(appAccess({ ...attendee, cancelled: true }), null);
    for (const status of ["cancelled", "refunded", "partly_refunded", "expired", ""]) {
      assert.equal(appAccess({ ...attendee, status }), null, status);
    }
    assert.equal(appAccess({ ...attendee, status: "pending", holdLapsed: true }), null);
  });
});

describe("cleanProfile", () => {
  it("puts text on one line and cuts it to length", () => {
    const profile = cleanProfile(
      { listed: true, about: `  Teacher,\n Green   Bay ${"x".repeat(200)}`, askAbout: " AI ", showEmail: true },
      true,
    );
    assert.equal(profile.about.startsWith("Teacher, Green Bay x"), true);
    assert.equal(profile.about.length, ABOUT_MAX);
    assert.equal(profile.askAbout, "AI");
    assert.equal(profile.showEmail, true);
  });

  it("cannot show an email the registration does not have", () => {
    assert.equal(cleanProfile({ listed: true, about: "", askAbout: "", showEmail: true }, false).showEmail, false);
  });
});

describe("searchPeople", () => {
  const people = [
    { name: "José Example", about: "Physics teacher", askAbout: "telescopes" },
    { name: "Ann Sample", about: "Engineer", askAbout: "" },
  ];

  it("finds every typed word in any field, without accents", () => {
    assert.deepEqual(searchPeople(people, "jose TELE"), [people[0]]);
    assert.deepEqual(searchPeople(people, "ann physics"), []);
    assert.deepEqual(searchPeople(people, "  "), people);
  });
});

describe("maps", () => {
  it("accepts only https links", () => {
    assert.equal(mapUrlProblem(""), null);
    assert.equal(mapUrlProblem("https://maps.example/x"), null);
    for (const bad of ["http://maps.example", "javascript:alert(1)", "maps"]) {
      assert.equal(typeof mapUrlProblem(bad), "string", bad);
    }
  });

  it("uses the editor's link, then a search for the place", () => {
    assert.equal(mapHref(" https://maps.example/x ", "Hall"), "https://maps.example/x");
    assert.equal(mapHref(null, "Main Hall & Chapel"), "https://www.google.com/maps/search/?api=1&query=Main%20Hall%20%26%20Chapel");
    assert.equal(mapHref("javascript:alert(1)", ""), null);
  });
});

describe("ticketUrl", () => {
  it("opens the check-in desk at one attendee", () => {
    assert.equal(ticketUrl("https://book.example", "e 1", "a1"), "https://book.example/events/e%201/check-in?ticket=a1");
  });
});

describe("appDays", () => {
  const item = (id: string, title: string, extra: Partial<ConferenceItem> = {}): ConferenceItem => ({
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
    ...extra,
  });
  const facts: Record<string, SessionFacts> = {
    a: { startsAt: "2027-04-16T15:00:00.000Z", endsAt: "2027-04-16T16:00:00.000Z", kind: "talk" },
    b: { startsAt: "2027-04-16T14:00:00.000Z", endsAt: null, kind: "lunch" },
  };

  it("orders a day by time and adds the room", () => {
    const days = appDays(
      [item("a", "Opening", { subtitle: "Ann Sample" }), item("b", "Lunch"), item("n", "News", { kind: "announcement" })],
      facts,
      { a: " Room 1 " },
      "America/Chicago",
    );
    assert.equal(days.length, 1);
    assert.deepEqual(
      days[0].sessions.map((s) => [s.id, s.kind, s.speaker, s.room, s.canSave]),
      [
        ["b", "", "", "", false],
        ["a", "", "Ann Sample", "Room 1", true],
      ],
    );
    assert.match(days[0].sessions[1].time, /10/);
  });

  it("keeps the page order when a start time is missing", () => {
    const days = appDays([item("a", "Opening"), item("c", "Later", { when_label: "Afternoon" })], facts, {}, "America/Chicago");
    assert.deepEqual(days.map((d) => d.heading), [""]);
    assert.deepEqual(days[0].sessions.map((s) => s.id), ["a", "c"]);
    assert.equal(days[0].sessions[1].time, "Afternoon");
  });

  it("is empty with no sessions", () => {
    assert.deepEqual(appDays([], {}, {}, "America/Chicago"), []);
  });
});

describe("saved sessions", () => {
  it("reads only a list of ids", () => {
    assert.deepEqual(readSaved('["a",1,"b"]'), ["a", "b"]);
    for (const bad of [null, "", "{", "{}", "null"]) assert.deepEqual(readSaved(bad), []);
  });

  it("adds and removes", () => {
    assert.deepEqual(toggleSaved(["a"], "b"), ["a", "b"]);
    assert.deepEqual(toggleSaved(["a", "b"], "a"), ["b"]);
  });
});

describe("appManifest", () => {
  it("opens the attendee's own link from the home screen", () => {
    const manifest = appManifest("Conference", "/a/abc");
    assert.equal(manifest.start_url, "/a/abc");
    assert.equal(manifest.display, "standalone");
  });
});
