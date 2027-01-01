import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function section(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0, `missing start marker: ${start}`);
  assert.ok(to > from, `missing end marker: ${end}`);
  return source.slice(from, to);
}

describe("registration integrity", () => {
  it("creates a registration in one transaction and does not undo by hand", () => {
    const source = readFileSync(join(root, "src/lib/crm/registration-public.ts"), "utf8");
    const create = section(source, "export const createRegistration", "async function placeParticipation");
    assert.equal(create.includes("withTransaction"), true);
    assert.equal(source.includes("undos"), false);
    const body = create.slice(create.indexOf("withTransaction"));
    assert.equal(body.includes("getSql("), false);
  });

  it("cancels a registration and an attendee in one transaction", () => {
    const source = readFileSync(join(root, "src/lib/crm/registration-desk.ts"), "utf8");
    const attendee = section(source, "export const cancelAttendee", "export const cancelRegistration");
    const registration = section(source, "export const cancelRegistration", "export const renameAttendee");
    assert.equal(attendee.includes("withTransaction"), true);
    assert.equal(registration.includes("withTransaction"), true);
    assert.equal(attendee.includes("for update"), true);
    assert.equal(registration.includes("for update"), true);
    assert.equal(attendee.slice(attendee.indexOf("withTransaction")).includes("getSql("), false);
    assert.equal(registration.slice(registration.indexOf("withTransaction")).includes("getSql("), false);
  });

  it("leaves lapsed holds for the desk, and mark paid reopens an expired registration", () => {
    const publicSource = readFileSync(join(root, "src/lib/crm/registration-public.ts"), "utf8");
    const create = section(publicSource, "export const createRegistration", "async function placeParticipation");
    assert.equal(create.includes("expireLapsedHolds"), false);
    const desk = readFileSync(join(root, "src/lib/crm/registration-desk.ts"), "utf8");
    const mark = section(desk, "export const markRegistrationPaid", "export const clearRegistrationReview");
    assert.equal(mark.slice(mark.indexOf("withTransaction")).includes("recordPayment(tx"), true);
    const payment = readFileSync(join(root, "src/lib/crm/registration-payment.ts"), "utf8");
    const paid = section(payment, "export async function recordPayment", "export async function applyStripePayment");
    assert.equal(paid.includes("reopenExpiredRegistration"), true);
    assert.equal(paid.includes("status in ('pending','expired')"), true);
  });

  it("applies a Stripe payment in one transaction, with the event and the registration locked", () => {
    const payment = readFileSync(join(root, "src/lib/crm/registration-payment.ts"), "utf8");
    const apply = payment.slice(payment.indexOf("export async function applyStripePayment"));
    const inside = apply.slice(apply.indexOf("withTransaction("));
    assert.equal(/\bsql\s*[`<]/.test(inside), false);
    assert.equal(inside.includes("on conflict (id) do nothing"), true);
    assert.equal(inside.split("for update").length - 1, 2);
    assert.equal(inside.includes("recordPayment(tx"), true);
  });

  it("caps public sign-up and tells staff when a registration links to a contact", () => {
    const publicSource = readFileSync(join(root, "src/lib/crm/registration-public.ts"), "utf8");
    const create = section(publicSource, "export const createRegistration", "async function placeParticipation");
    assert.equal(create.includes("register-ok:"), true);
    assert.equal(create.includes("purchaserRefuses"), true);
    assert.equal(create.includes("countsAsFailure"), true);
    assert.equal(create.includes("linkedTaskTitle"), true);
    const register = readFileSync(join(root, "src/routes/p/$slug/register.tsx"), "utf8");
    const consent = readFileSync(join(root, "src/routes/c/$token.tsx"), "utf8");
    assert.equal(register.includes("turnstile?.reset("), true);
    assert.equal(consent.includes("turnstile?.reset("), true);
  });

  it("sends the conference and register headers to the chapter website", () => {
    for (const file of ["src/components/conference-page.tsx", "src/routes/p/$slug/register.tsx"]) {
      const headers = readFileSync(join(root, file), "utf8").match(/<header[\s\S]*?<\/header>/g) ?? [];
      assert.ok(headers.length > 0, `no header in ${file}`);
      for (const header of headers) {
        assert.equal(header.includes('href="https://scs-wisconsin-usa.org/"'), true, file);
        assert.equal(header.includes('href="/site"'), false, file);
      }
    }
  });
});
