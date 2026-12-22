import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  organizationForRole,
  personForRole,
  seesContactDetails,
  VIEWER_HIDDEN_PERSON_FIELDS,
} from "./viewer-rules.ts";

const row = {
  display_name: "Ada Example",
  honorific: "Dr.",
  religious_title: "Sister",
  academic_title: "Professor",
  city: "Madison",
  state: "WI",
  status: "active",
  email: "ada@example.org",
  phone: "555-0100",
  mobile: "555-0101",
  street: "1 Example St",
  street2: "Suite 2",
  postal_code: "53703",
  website: "https://example.org",
  dietary: "no nuts",
  notes: "board",
};

describe("personForRole", () => {
  it("returns the same values for an admin or an editor", () => {
    const admin = personForRole("admin", row);
    const editor = personForRole("editor", row);
    assert.equal(admin, row);
    assert.equal(editor, row);
    assert.equal(admin.email, "ada@example.org");
    assert.equal(editor.notes, "board");
    assert.equal(admin.city, "Madison");
    assert.equal(editor.status, "active");
  });

  it("nulls every hidden field for a viewer and keeps name, titles, city, state, and status", () => {
    const seen = personForRole("viewer", row);
    assert.notEqual(seen, row);
    for (const field of VIEWER_HIDDEN_PERSON_FIELDS) {
      assert.equal(seen[field], null);
    }
    assert.equal(seen.display_name, "Ada Example");
    assert.equal(seen.honorific, "Dr.");
    assert.equal(seen.religious_title, "Sister");
    assert.equal(seen.academic_title, "Professor");
    assert.equal(seen.city, "Madison");
    assert.equal(seen.state, "WI");
    assert.equal(seen.status, "active");
    assert.equal(row.email, "ada@example.org");
  });

  it("treats an unknown role as a viewer", () => {
    const seen = personForRole("guest", row);
    assert.equal(seen.email, null);
    assert.equal(seen.phone, null);
    assert.equal(seen.dietary, null);
    assert.equal(seen.display_name, "Ada Example");
  });

  it("does not add fields that were not on the row", () => {
    const sparse = { display_name: "Ada Example", city: "Madison", status: "active" };
    const seen = personForRole("viewer", sparse);
    assert.deepEqual(Object.keys(seen), ["display_name", "city", "status"]);
    assert.equal(seen.display_name, "Ada Example");
    assert.equal(seen.city, "Madison");
    assert.equal(seen.status, "active");
  });
});

describe("organizationForRole", () => {
  const org = { name: "Parish Hall", notes: "door code", parking_notes: "lot B" };

  it("returns the same object for an admin or an editor", () => {
    assert.equal(organizationForRole("admin", org), org);
    assert.equal(organizationForRole("editor", org), org);
    assert.equal(organizationForRole("editor", org).notes, "door code");
  });

  it("nulls notes for a viewer and leaves the other notes", () => {
    const seen = organizationForRole("viewer", org);
    assert.notEqual(seen, org);
    assert.equal(seen.notes, null);
    assert.equal(seen.name, "Parish Hall");
    assert.equal(seen.parking_notes, "lot B");
    assert.equal(org.notes, "door code");
  });

  it("leaves a row without notes unchanged", () => {
    const sparse = { name: "Parish Hall", city: "Madison" };
    const seen = organizationForRole("viewer", sparse);
    assert.deepEqual(seen, sparse);
    assert.equal(Object.hasOwn(seen, "notes"), false);
  });
});

describe("seesContactDetails", () => {
  it("is true only for an admin or an editor", () => {
    assert.equal(seesContactDetails("admin"), true);
    assert.equal(seesContactDetails("editor"), true);
    assert.equal(seesContactDetails("viewer"), false);
    assert.equal(seesContactDetails("guest"), false);
  });
});
