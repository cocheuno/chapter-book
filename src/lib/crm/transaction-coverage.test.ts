import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));

function source(name: string): string {
  return readFileSync(join(dir, name), "utf8");
}

const files = {
  actions: source("actions.ts"),
  app: source("attendee-app.ts"),
  comments: source("attendee-comments.ts"),
  messages: source("attendee-messages.ts"),
  conference: source("conference-public.ts"),
  desk: source("registration-desk.ts"),
  emails: source("person-emails.ts"),
  eventDetails: source("event-details.ts"),
  eventPage: source("event-page.ts"),
  operators: source("operators.ts"),
  safe: source("safe-environment-server.ts"),
  segments: source("segments.ts"),
  setup: source("registration-setup.ts"),
  site: source("site.ts"),
  tags: source("tags.ts"),
};

/** Each of these handlers writes more than once, so the whole sequence is one transaction. */
const covered: { name: string; file: keyof typeof files }[] = [
  { name: "makeAppLink", file: "app" },
  { name: "saveAppDirections", file: "app" },
  { name: "setAttendeeApp", file: "app" },
  { name: "replaceAppLink", file: "app" },
  { name: "postComment", file: "comments" },
  { name: "turnOnMessages", file: "messages" },
  { name: "sendMessage", file: "messages" },
  { name: "setAppMessages", file: "messages" },
  { name: "readReportedMessages", file: "messages" },
  { name: "closeMessageReport", file: "messages" },
  { name: "setMessagesStopped", file: "messages" },
  { name: "setAppComments", file: "comments" },
  { name: "removeComment", file: "comments" },
  { name: "createPerson", file: "actions" },
  { name: "updatePerson", file: "actions" },
  { name: "createOrganization", file: "actions" },
  { name: "createEvent", file: "actions" },
  { name: "updateEvent", file: "actions" },
  { name: "cloneEvent", file: "actions" },
  { name: "walkUpCheckIn", file: "actions" },
  { name: "closeDoor", file: "actions" },
  { name: "reopenDoor", file: "actions" },
  { name: "sendMail", file: "actions" },
  { name: "logTouch", file: "actions" },
  { name: "addMissingChecklistItems", file: "actions" },
  { name: "addInvite", file: "actions" },
  { name: "updateChapter", file: "actions" },
  { name: "addListItem", file: "actions" },
  { name: "addSuggestedListItems", file: "actions" },
  { name: "deleteListItem", file: "actions" },
  { name: "savePart", file: "setup" },
  { name: "removePart", file: "setup" },
  { name: "saveTicketType", file: "setup" },
  { name: "removeTicketType", file: "setup" },
  { name: "saveRegistrationPage", file: "setup" },
  { name: "saveAgreement", file: "setup" },
  { name: "setBookRegistration", file: "setup" },
  { name: "acceptInvite", file: "operators" },
  { name: "removeUnassignedAccount", file: "operators" },
  { name: "inviteOperator", file: "operators" },
  { name: "revokeInvite", file: "operators" },
  { name: "setOperatorRole", file: "operators" },
  { name: "setOperatorDisabled", file: "operators" },
  { name: "saveSegment", file: "segments" },
  { name: "deleteSegment", file: "segments" },
  { name: "saveSiteSettings", file: "site" },
  { name: "saveHomepage", file: "site" },
  { name: "saveSiteItem", file: "site" },
  { name: "removeSiteItem", file: "site" },
  { name: "setEventWebPage", file: "eventPage" },
  { name: "addEventDetail", file: "eventDetails" },
  { name: "saveEventDetail", file: "eventDetails" },
  { name: "moveEventDetail", file: "eventDetails" },
  { name: "removeEventDetail", file: "eventDetails" },
  { name: "getConferenceDesk", file: "conference" },
  { name: "saveConferenceCopy", file: "conference" },
  { name: "saveConferenceVenue", file: "conference" },
  { name: "addConferenceSpeaker", file: "conference" },
  { name: "saveConferenceSpeaker", file: "conference" },
  { name: "removeConferenceSpeaker", file: "conference" },
  { name: "saveConferenceSession", file: "conference" },
  { name: "addConferenceSession", file: "conference" },
  { name: "removeConferenceSession", file: "conference" },
  { name: "addPersonEmail", file: "emails" },
  { name: "removePersonEmail", file: "emails" },
  { name: "setSafeEnvironment", file: "safe" },
  { name: "renameAttendee", file: "desk" },
  { name: "markPaperConsent", file: "desk" },
  { name: "addPersonTag", file: "tags" },
];

/**
 * These two audited handlers stay outside one transaction on purpose.
 * importPeople: each imported row is saved in its own transaction on purpose.
 * createResetLink: the reset token is issued through the sign-in library on its own connection.
 */
const allowOutside = ["importPeople", "createResetLink"];

function handlerSlice(text: string, name: string): string {
  const startMark = `export const ${name} = createServerFn`;
  const start = text.indexOf(startMark);
  assert.ok(start >= 0, `missing ${name}`);
  const from = text.slice(start);
  const next = from.indexOf("\nexport const ", startMark.length);
  return next === -1 ? from : from.slice(0, next);
}

describe("transaction coverage", () => {
  for (const { name, file } of covered) {
    it(`${name} keeps every write on the transaction`, () => {
      const slice = handlerSlice(files[file], name);
      const at = slice.indexOf("withTransaction(");
      assert.ok(at >= 0, `${name} calls withTransaction`);
      const inside = slice.slice(at);
      assert.equal(/\bsql\s*[`<]/.test(inside), false, `${name} uses the outer sql handle`);
      assert.equal(inside.includes("getSql("), false, `${name} calls getSql`);
    });
  }

  it("finds every other audited handler that writes more than once", () => {
    const found = new Set<string>();
    const missing: string[] = [];
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const text = source(file);
      const marks = text.matchAll(/export const (\w+) = createServerFn/g);
      for (const mark of marks) {
        const name = mark[1];
        if (!name) continue;
        found.add(name);
        const slice = handlerSlice(text, name);
        const audited = slice.includes("recordAudit(") || slice.includes("auditSetup(");
        const writes =
          /\binsert\s+into\b/i.test(slice) ||
          /\bdelete\s+from\b/i.test(slice) ||
          /\bupdate\s+(?:"[A-Za-z0-9_]+"|\w+)\s+set\b/i.test(slice);
        if (!audited || !writes || slice.includes("withTransaction(")) continue;
        if (allowOutside.includes(name)) continue;
        missing.push(`${name} in ${file}`);
      }
    }
    assert.deepEqual(
      allowOutside.filter((name) => found.has(name)).sort(),
      [...allowOutside].sort(),
    );
    assert.deepEqual(missing, []);
  });
});
