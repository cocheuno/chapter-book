/**
 * A person-party row counts as attended when the guest status is attended,
 * or when a check-in time is stored.
 */
export function countsAsAttended(
  guestStatus: string | null | undefined,
  checkedInAt: Date | string | null | undefined,
): boolean {
  if (guestStatus === "attended") return true;
  if (checkedInAt == null) return false;
  if (checkedInAt instanceof Date) return !Number.isNaN(checkedInAt.getTime());
  return checkedInAt.trim() !== "";
}

/** The person-page line. No date when they have not attended. */
export function attendanceLine(count: number, lastDate: string | null): string {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (n === 0 || !lastDate) return n === 0 ? "Events attended: 0" : `Events attended: ${n}`;
  return `Events attended: ${n} · last: ${lastDate}`;
}

/** How a person stands with one event, for their page. What happened at the door wins over the registration. */
export function gatheringStatus(input: {
  guestStatus: string | null;
  checkedIn: boolean;
  registrationStatus: string | null;
}): string {
  const guest = input.guestStatus ?? "";
  if (guest === "attended" || input.checkedIn) return "Attended";
  if (guest === "no_show") return "Did not come";
  switch (input.registrationStatus) {
    case "refunded":
      return "Registration refunded";
    case "cancelled":
      return "Registration cancelled";
    case "expired":
      return "Registration expired";
    case "paid":
    case "free":
    case "pending":
      if (guest !== "attending") return "Registration cancelled";
      if (input.registrationStatus === "pending") return "Registered, payment due";
      return input.registrationStatus === "paid" ? "Registered and paid" : "Registered";
    default:
      break;
  }
  const words = guest.replaceAll("_", " ");
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

/** The partner-page line. */
export function houseAttendanceLine(count: number): string {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  return `People who came through this house: ${n}`;
}
