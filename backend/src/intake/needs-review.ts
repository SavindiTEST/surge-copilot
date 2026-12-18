/** HR-03 / HR-10b: a CV that was read but that HR should check against the original. */
export function needsReview(input: { ocrConfidence: number | string | null | undefined; flagged: boolean; skills?: unknown[] | null; roles?: unknown[] | null }) {
  const poorScan = input.ocrConfidence !== null && input.ocrConfidence !== undefined && Number(input.ocrConfidence) < 70;
  const nothingFound = !input.skills?.length && !input.roles?.length;

  return input.flagged || poorScan || nothingFound;
}
