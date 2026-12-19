/** This window's thread visits, most recent first. Lives in memory only. */
let visits: readonly string[] = [];

export function readThreadVisits(): readonly string[] {
  return visits;
}

export function recordThreadVisit(threadKey: string): void {
  visits = [threadKey, ...visits.filter((key) => key !== threadKey)];
}
