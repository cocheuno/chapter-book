/** Contact fields a view-only account must not receive. Unknown roles count as viewers. */

export const VIEWER_HIDDEN_PERSON_FIELDS = [
  "email",
  "phone",
  "mobile",
  "street",
  "street2",
  "postal_code",
  "website",
  "dietary",
  "notes",
] as const;

export function seesContactDetails(role: string): boolean {
  return role === "admin" || role === "editor";
}

/** Free-text notes a view-only account must not receive. Hall and calendar notes stay. */
export const VIEWER_HIDDEN_ORGANIZATION_FIELDS = ["notes"] as const;

/** Admin and editor keep the same row. Anyone else gets a copy with hidden fields that are already present set to null. */
export function personForRole<T extends object>(role: string, row: T): T {
  if (seesContactDetails(role)) return row;
  const copy = { ...row };
  const record = copy as Record<string, unknown>;
  for (const field of VIEWER_HIDDEN_PERSON_FIELDS) {
    if (Object.hasOwn(record, field)) record[field] = null;
  }
  return copy;
}

/** Admin and editor keep the same row. Anyone else gets a copy with organization notes that are already present set to null. */
export function organizationForRole<T extends object>(role: string, row: T): T {
  if (seesContactDetails(role)) return row;
  const copy = { ...row };
  const record = copy as Record<string, unknown>;
  for (const field of VIEWER_HIDDEN_ORGANIZATION_FIELDS) {
    if (Object.hasOwn(record, field)) record[field] = null;
  }
  return copy;
}
