import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MESSAGES_BEFORE_REPLY,
  MESSAGES_PER_HOUR,
  MESSAGE_MAX,
  NEW_PEOPLE_PER_HOUR,
  messageProblem,
  writeProblem,
  type WriteState,
} from "./attendee-message-rules.ts";

const open: WriteState = {
  me: { listed: true, stopped: false },
  them: { open: true, listed: true, active: true },
  iBlocked: false,
  theyBlocked: false,
  theyWrote: false,
  sent: 0,
};
const met: WriteState = { ...open, theyWrote: true };

describe("writeProblem", () => {
  it("lets two people in the list write", () => {
    assert.equal(writeProblem(open), null);
  });

  it("needs both in the list for a first message", () => {
    assert.match(writeProblem({ ...open, me: { listed: false, stopped: false } }) ?? "", /^Join the people list/);
    assert.ok(writeProblem({ ...open, them: { ...open.them, listed: false } }));
  });

  it("lets someone answer after either of them left the list", () => {
    assert.equal(writeProblem({ ...met, me: { listed: false, stopped: false } }), null);
    assert.equal(writeProblem({ ...met, them: { ...met.them, listed: false } }), null);
  });

  it("does not tell a blocked person that they are blocked", () => {
    const away = writeProblem({ ...met, them: { ...met.them, open: false } });
    assert.ok(away);
    assert.equal(writeProblem({ ...met, theyBlocked: true }), away);
    assert.equal(writeProblem({ ...met, them: { ...met.them, active: false } }), away);
  });

  it("stops me when I blocked them, or staff stopped me", () => {
    assert.match(writeProblem({ ...met, iBlocked: true }) ?? "", /^You blocked/);
    assert.match(writeProblem({ ...met, me: { listed: true, stopped: true } }) ?? "", /staff/);
  });

  it("waits for an answer after a few messages", () => {
    assert.equal(writeProblem({ ...open, sent: MESSAGES_BEFORE_REPLY - 1 }), null);
    assert.ok(writeProblem({ ...open, sent: MESSAGES_BEFORE_REPLY }));
    assert.equal(writeProblem({ ...met, sent: 500 }), null);
  });
});

describe("messageProblem", () => {
  const used = { lastHour: 0, newPeople: 0, firstToThem: true };

  it("needs words, and not too many", () => {
    assert.equal(messageProblem("Hi", used), null);
    assert.ok(messageProblem("", used));
    assert.ok(messageProblem("x".repeat(MESSAGE_MAX + 1), used));
  });

  it("slows down someone who writes to everybody", () => {
    assert.ok(messageProblem("Hi", { ...used, lastHour: MESSAGES_PER_HOUR }));
    assert.ok(messageProblem("Hi", { ...used, newPeople: NEW_PEOPLE_PER_HOUR }));
    assert.equal(messageProblem("Hi", { ...used, newPeople: NEW_PEOPLE_PER_HOUR, firstToThem: false }), null);
  });
});
