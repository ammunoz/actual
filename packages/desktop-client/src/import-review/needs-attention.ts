import { rowKey } from '@actual-app/core/server/transactions/import/review/index';
import type {
  PreviewRow,
  RowEvaluation,
} from '@actual-app/core/server/transactions/import/review/index';

/**
 * Whether a row still needs the user's attention: undecided, and held back
 * or carrying a warning.
 */
export function needsAttention(
  row: Pick<PreviewRow, 'decision'>,
  evaluation: Pick<RowEvaluation, 'held' | 'gate'> | undefined,
): boolean {
  return (
    row.decision === 'pending' &&
    evaluation !== undefined &&
    (evaluation.held || evaluation.gate === 'warn')
  );
}

/**
 * Find the nearest row needing attention strictly after or before `from`,
 * without wrapping.
 */
export function findNeedsAttention(
  rows: readonly PreviewRow[],
  evaluations: ReadonlyMap<string, RowEvaluation>,
  from: number,
  direction: 1 | -1,
): number {
  for (
    let index = from + direction;
    index >= 0 && index < rows.length;
    index += direction
  ) {
    if (needsAttention(rows[index], evaluations.get(rowKey(rows[index])))) {
      return index;
    }
  }
  return -1;
}
