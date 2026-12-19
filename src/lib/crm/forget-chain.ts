const MAX_MERGE_PASSES = 20;

/** Merged ids from this pass that are not already known. Blank and repeated ids are skipped. */
export function nextMergedIds(
  known: readonly string[],
  mergedIds: readonly (string | null | undefined)[],
): string[] {
  const seen = new Set(known);
  const next: string[] = [];
  for (const id of mergedIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  return next;
}

/**
 * The forgotten person, then everyone merged into them, following chains.
 * Each pass asks for merged ids of everyone found so far. A pass that adds
 * nobody stops the walk. A cycle stops the same way. The walk also stops
 * after 20 passes.
 */
export async function collectMergedPersonIds(
  startId: string,
  readMergedIds: (
    known: readonly string[],
  ) => readonly (string | null | undefined)[] | Promise<readonly (string | null | undefined)[]>,
): Promise<string[]> {
  const known = [startId];
  for (let pass = 0; pass < MAX_MERGE_PASSES; pass++) {
    const next = nextMergedIds(known, await readMergedIds(known));
    if (next.length === 0) break;
    known.push(...next);
  }
  return known;
}
