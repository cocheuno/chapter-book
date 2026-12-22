import { checklistDueOn } from "./checklist.ts";

/** The last day of "Due this week": today and the six days after it. */
export function lastDayOfWeek(today: string): string {
  return checklistDueOn(today, 6);
}

/** Open tasks for Home, in the order given. Dates are YYYY-MM-DD. Later tasks are left out. */
export function splitHomeTasks<T extends { due_on: string | null }>(
  rows: readonly T[],
  today: string,
): { overdue: T[]; week: T[]; undated: T[] } {
  const lastDay = lastDayOfWeek(today);
  const overdue: T[] = [];
  const week: T[] = [];
  const undated: T[] = [];
  for (const row of rows) {
    if (!row.due_on) undated.push(row);
    else if (row.due_on < today) overdue.push(row);
    else if (row.due_on <= lastDay) week.push(row);
  }
  return { overdue, week, undated };
}
