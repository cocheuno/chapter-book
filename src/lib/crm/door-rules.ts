function participationIds(detail: unknown): string[] {
  let value = detail;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  if (!value || typeof value !== "object") return [];
  const ids = (value as { participationIds?: unknown }).participationIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/**
 * Guests marked no-show by every "Close door" since the last undo.
 * Rows are the event's door entries from the activity log, newest first.
 */
export function doorUndoIds(rows: readonly { action: string; detail: unknown }[]): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.action === "door_reopened") break;
    if (row.action !== "door_closed") continue;
    for (const id of participationIds(row.detail)) ids.add(id);
  }
  return [...ids];
}
