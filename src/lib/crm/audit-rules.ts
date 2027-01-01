export const AUDIT_GROUPS = ["operators", "website", "registration", "exports", "mail", "chapter", "people"] as const;

export type AuditGroup = (typeof AUDIT_GROUPS)[number];

export const AUDIT_ACTIONS: Record<string, { label: string; group: AuditGroup }> = {
  operator_invited: { label: "Operator invited", group: "operators" },
  invite_revoked: { label: "Invite revoked", group: "operators" },
  invite_accepted: { label: "Invite accepted", group: "operators" },
  role_changed: { label: "Role changed", group: "operators" },
  operator_disabled: { label: "Operator disabled", group: "operators" },
  operator_restored: { label: "Operator restored", group: "operators" },
  two_factor_reset: { label: "Two-step sign-in reset", group: "operators" },
  reset_link_created: { label: "Reset link created", group: "operators" },
  account_removed: { label: "Account removed", group: "operators" },
  sessions_revoked: { label: "Sessions revoked", group: "operators" },
  password_reset_used: { label: "Password reset used", group: "operators" },
  sign_in_locked: { label: "Sign-in locked after wrong passwords", group: "operators" },
  site_item_created: { label: "Website item created", group: "website" },
  site_item_published: { label: "Website item published", group: "website" },
  site_item_unpublished: { label: "Website item unpublished", group: "website" },
  site_item_saved: { label: "Website item saved", group: "website" },
  site_item_removed: { label: "Website item removed", group: "website" },
  site_settings_saved: { label: "Website settings saved", group: "website" },
  conference_copy_saved: { label: "Conference copy saved", group: "website" },
  conference_venue_saved: { label: "Conference venue saved", group: "website" },
  conference_speaker_added: { label: "Speaker added", group: "website" },
  conference_speaker_saved: { label: "Speaker saved", group: "website" },
  conference_speaker_removed: { label: "Speaker removed", group: "website" },
  conference_session_added: { label: "Session added", group: "website" },
  conference_session_saved: { label: "Session saved", group: "website" },
  conference_session_removed: { label: "Session removed", group: "website" },
  event_detail_added: { label: "Cost and logistics entry added", group: "website" },
  event_detail_saved: { label: "Cost and logistics entry saved", group: "website" },
  event_detail_moved: { label: "Cost and logistics entry moved", group: "website" },
  event_detail_removed: { label: "Cost and logistics entry removed", group: "website" },
  event_web_page_set: { label: "Event web page set", group: "website" },
  homepage_saved: { label: "Homepage saved", group: "website" },
  site_items_reordered: { label: "Website list reordered", group: "website" },
  registration_setup_saved: { label: "Registration setup saved", group: "registration" },
  ticket_price_changed: { label: "Ticket price or link changed", group: "registration" },
  registration_created: { label: "Registration created", group: "registration" },
  registration_switch: { label: "Registration switch", group: "registration" },
  registration_cancelled: { label: "Registration cancelled", group: "registration" },
  registration_marked_paid: { label: "Registration marked paid", group: "registration" },
  registration_refunded: { label: "Registration refunded", group: "registration" },
  registration_hold_expired: { label: "Registration hold expired", group: "registration" },
  registration_review_cleared: { label: "Registration review cleared", group: "registration" },
  attendee_cancelled: { label: "Attendee cancelled", group: "registration" },
  attendee_renamed: { label: "Attendee renamed", group: "registration" },
  confirmation_viewed: { label: "Confirmation viewed", group: "registration" },
  consent_detail_viewed: { label: "Consent details viewed", group: "registration" },
  consent_received: { label: "Consent received", group: "registration" },
  consent_details_purged: { label: "Consent details deleted", group: "registration" },
  attendee_app_on: { label: "Attendee app turned on", group: "registration" },
  attendee_app_off: { label: "Attendee app turned off", group: "registration" },
  attendee_app_saved: { label: "Attendee app saved", group: "registration" },
  attendee_comments_on: { label: "Attendee comments turned on", group: "registration" },
  attendee_comments_off: { label: "Attendee comments turned off", group: "registration" },
  attendee_comment_removed: { label: "Attendee comment removed", group: "registration" },
  attendee_messages_on: { label: "Attendee messages turned on", group: "registration" },
  attendee_messages_off: { label: "Attendee messages turned off", group: "registration" },
  attendee_messages_read: { label: "Reported messages read", group: "registration" },
  attendee_messages_report_closed: { label: "Message report closed", group: "registration" },
  attendee_messages_stopped: { label: "Attendee stopped from sending messages", group: "registration" },
  attendee_messages_allowed: { label: "Attendee allowed to send messages again", group: "registration" },
  attendee_app_link: { label: "Attendee app link replaced", group: "registration" },
  door_closed: { label: "Door closed", group: "registration" },
  door_reopened: { label: "Door reopened", group: "registration" },
  export: { label: "Export", group: "exports" },
  mailing_sent: { label: "Mail sent", group: "mail" },
  mail_released: { label: "Held mail released", group: "mail" },
  mail_discarded: { label: "Held mail discarded", group: "mail" },
  mail_retried: { label: "Mail tried again", group: "mail" },
  mail_test_sent: { label: "Test message sent", group: "mail" },
  mail_bounced: { label: "Mail bounced", group: "mail" },
  mail_failed: { label: "Mail failed", group: "mail" },
  mail_complaint: { label: "Mail marked as spam", group: "mail" },
  chapter_saved: { label: "Chapter saved", group: "chapter" },
  list_item_removed: { label: "List item removed", group: "chapter" },
  person_merged: { label: "People merged", group: "people" },
  email_added: { label: "Other email added", group: "people" },
  email_removed: { label: "Other email removed", group: "people" },
  email_made_main: { label: "Main email changed", group: "people" },
  segment_saved: { label: "Saved list saved", group: "people" },
  segment_deleted: { label: "Saved list deleted", group: "people" },
  person_forgotten: { label: "Person forgotten", group: "people" },
  people_imported: { label: "People imported", group: "people" },
  safe_env_saved: { label: "Safe environment saved", group: "people" },
  registration_changes_applied: { label: "Registration changes applied", group: "people" },
  registration_changes_dismissed: { label: "Registration changes dismissed", group: "people" },
  person_filled_from_registration: { label: "Person filled from registration", group: "people" },
};

const SECRET_KEY = /token|hash|password|secret|html|body|link|url/i;

function asText(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

/** Field names whose values differ, in the order of `fields`. */
export function changedFields(before: object, after: object, fields: readonly string[]): string[] {
  const left = before as Record<string, unknown>;
  const right = after as Record<string, unknown>;
  return fields.filter((field) => asText(left[field]) !== asText(right[field]));
}

/** One-level copy with secret and bulky keys removed. */
export function safeDetail(detail: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  if (!detail) return copy;
  for (const [key, value] of Object.entries(detail)) {
    if (SECRET_KEY.test(key)) continue;
    copy[key] = value;
  }
  return copy;
}

export function actionsInGroup(group: AuditGroup): string[] {
  return Object.entries(AUDIT_ACTIONS)
    .filter(([, meta]) => meta.group === group)
    .map(([action]) => action);
}

function changedLine(detail: Record<string, unknown>): string {
  if (!Array.isArray(detail.changed) || detail.changed.length === 0) return "";
  return `changed: ${detail.changed.map((field) => String(field)).join(", ")}`;
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

/** One short line for the activity list. Unknown actions stay blank. */
export function auditSummary(action: string, detail: Record<string, unknown> | null | undefined): string {
  const row = detail ?? {};
  switch (action) {
    case "role_changed":
    case "attendee_renamed":
    case "email_made_main":
      return `${text(row.from)} → ${text(row.to)}`;
    case "site_item_published":
    case "site_item_unpublished":
    case "site_item_saved":
    case "site_settings_saved":
    case "chapter_saved":
      return changedLine(row);
    case "export":
      return `${Number(row.rows ?? 0)} rows`;
    case "mail_released":
    case "mail_discarded":
      return `${Number(row.count ?? 0)} messages`;
    case "mailing_sent":
      return `${Number(row.recipients ?? 0)} recipients, ${Number(row.skipped ?? 0)} skipped`;
    case "operator_invited":
    case "invite_accepted":
      return [text(row.email), text(row.role)].filter(Boolean).join(", ");
    case "invite_revoked":
    case "operator_disabled":
    case "operator_restored":
    case "two_factor_reset":
    case "reset_link_created":
    case "account_removed":
      return text(row.email);
    case "sessions_revoked":
      return `${Number(row.count ?? 0)} sessions`;
    case "email_added":
    case "email_removed":
      return text(row.email);
    case "site_item_created":
      return row.published === true || row.published === "true" ? "published" : "draft";
    case "site_item_removed":
    case "conference_copy_saved":
    case "conference_venue_saved":
    case "conference_speaker_added":
    case "conference_speaker_saved":
    case "conference_speaker_removed":
    case "conference_session_added":
    case "conference_session_saved":
    case "conference_session_removed":
    case "event_detail_added":
    case "event_detail_saved":
    case "event_detail_moved":
    case "event_detail_removed":
      return text(row.name || row.title);
    case "registration_setup_saved":
    case "ticket_price_changed":
      return [text(row.what), text(row.name)].filter(Boolean).join(": ");
    case "registration_switch":
    case "event_web_page_set":
      if (typeof row.enabled === "boolean") return row.enabled ? "on" : "off";
      return row.itemId ? "on" : "off";
    case "registration_created":
      return `${Number(row.attendees ?? 0)} attendees`;
    case "registration_cancelled":
    case "attendee_cancelled":
    case "confirmation_viewed":
    case "registration_hold_expired":
    case "registration_review_cleared":
      return text(row.code);
    case "registration_marked_paid":
    case "registration_refunded":
      return [text(row.code), row.amountCents == null ? "" : String(row.amountCents)].filter(Boolean).join(", ");
    case "consent_received":
      return [text(row.code), text(row.method)].filter(Boolean).join(", ");
    case "consent_details_purged":
      return `${Number(row.rows ?? 0)} rows`;
    case "door_closed":
      return `${Number(row.count ?? 0)} marked no-show`;
    case "door_reopened":
      return `${Number(row.count ?? 0)} set back to attending`;
    case "list_item_removed":
      return [text(row.list), text(row.value)].filter(Boolean).join(": ");
    case "person_merged":
      return `${text(row.mergedName)} → ${text(row.keptName)}`;
    case "segment_saved":
    case "segment_deleted":
      return text(row.name);
    case "person_forgotten":
      return text(row.on);
    case "people_imported":
      return `${Number(row.created ?? 0)} created, ${Number(row.tasks ?? 0)} tasks`;
    case "safe_env_saved":
      return changedLine(row);
    case "registration_changes_applied":
    case "person_filled_from_registration":
      return [text(row.code), Array.isArray(row.fields) ? row.fields.map((field) => String(field)).join(", ") : ""]
        .filter(Boolean)
        .join(": ");
    case "registration_changes_dismissed":
      return text(row.code);
    default:
      return "";
  }
}

/** Where "Open" goes, or null when the row has nowhere to land. */
export function auditHref(
  entity: string,
  entityId: string | null | undefined,
  detail: Record<string, unknown> | null | undefined,
  action = "",
): string | null {
  const id = entityId ?? "";
  if (entity === "event" && id) return `/events/${id}`;
  if ((entity === "registration" || entity === "registration_attendee") && detail?.eventId) {
    return `/events/${String(detail.eventId)}/registrations`;
  }
  if (entity === "site_item" && id && action !== "site_item_removed") return `/website?item=${id}`;
  if (entity === "mailing" && id) return `/mail/${id}`;
  if (entity === "operator" || entity === "chapter") return "/chapter";
  if (entity === "person" && id) return `/people/${id}`;
  return null;
}
