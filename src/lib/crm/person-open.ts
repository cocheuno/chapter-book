import type { Sql } from "@/lib/db";

/** A forgotten person stays in attendance counts and cannot be edited. */
export async function assertPersonOpen(sql: Sql, chapterId: string, personId: string): Promise<void> {
  const rows = await sql<{ forgotten_at: string | Date | null }>`
    select forgotten_at from persons
    where id = ${personId} and chapter_id = ${chapterId}
  `;
  if (!rows[0]) throw new Error("Person not found.");
  if (rows[0].forgotten_at != null) {
    throw new Error("This person was removed and cannot be changed.");
  }
}
