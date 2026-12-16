// Percentages 0 to 100 with one decimal, null when the denominator is 0.
export function percent(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : Math.round((numerator / denominator) * 1000) / 10;
}

// Escalation precision and recall, "should escalate" being the positive class.
export function escalationRates({ tp, fp, fn }: { tp: number; fp: number; fn: number }): {
  precision: number | null;
  recall: number | null;
} {
  return { precision: percent(tp, tp + fp), recall: percent(tp, tp + fn) };
}
