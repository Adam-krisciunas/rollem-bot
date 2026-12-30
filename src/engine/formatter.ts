import { formatNumber } from './evaluator.js';
import type { RollEntryResult, SingleRollResult } from './types.js';

const DISCORD_MAX_LENGTH = 1950;

function formatSingleLine(result: SingleRollResult, includeLabel: boolean): string {
  const totalStr = `\` ${formatNumber(result.total)} \``;
  const labelPrefix = includeLabel && result.label ? `'${result.label}', ` : '';

  if (result.comparison) {
    const badge = result.comparison.passed ? '✅ Pass' : '❌ Fail';
    return `${labelPrefix}${totalStr} (${badge}) ⟵ ${result.rendered}`;
  }

  return `${labelPrefix}${totalStr} ⟵ ${result.rendered}`;
}

/**
 * Formats one or more evaluated roll entries in crisp Rollem-inspired Discord Markdown.
 *
 * Examples:
 * - Single roll:
 *   ` 18 ` ⟵ [**13**] + 5
 * - Labeled roll:
 *   'perception', ` 18 ` ⟵ [**13**] + 5
 * - Repeated roll (`6#4d6d1` or `3x 1d20+5`):
 *   **6#4d6d1** (stats)
 *   • ` 15 ` ⟵ [**6**, 5, 4, ~~2~~]
 *   ...
 *   *Total: **78** • Avg: 13 • Range: 10–17*
 * - Multiple rolls (`1d20+5 attack; 2d6+3 damage`):
 *   'attack', ` 19 ` ⟵ [14] + 5
 *   'damage', ` 11 ` ⟵ [5, 3] + 3
 */
export function formatRollResults(
  entries: RollEntryResult[],
  options?: { mentionUser?: string; maxLength?: number },
): string {
  const maxLength = options?.maxLength ?? DISCORD_MAX_LENGTH;
  const sections: string[] = [];

  for (const entry of entries) {
    if (entry.repeat === 1) {
      sections.push(formatSingleLine(entry.results[0], true));
    } else {
      const headerLabel = entry.label ? ` — *${entry.label}*` : '';
      const lines: string[] = [`**${entry.rawExpression}**${headerLabel}`];
      for (const r of entry.results) {
        lines.push(`• ${formatSingleLine(r, false)}`);
      }
      if (entry.summary) {
        const s = entry.summary;
        const passPart =
          s.passes !== undefined ? ` • Passes: **${s.passes}/${entry.repeat}**` : '';
        const avgDisplay = formatNumber(Number(s.average.toFixed(2)));
        lines.push(
          `*Total: **${formatNumber(s.sum)}** • Avg: ${avgDisplay} • Range: ${formatNumber(s.min)}–${formatNumber(s.max)}${passPart}*`,
        );
      }
      sections.push(lines.join('\n'));
    }
  }

  // If multiple distinct roll entries were rolled together (and none are single repeated blocks with their own total),
  // keep them neatly separated by newlines.
  let output = sections.join('\n');
  if (options?.mentionUser) {
    output = `${options.mentionUser}\n${output}`;
  }

  if (output.length > maxLength) {
    const suffix = '\n…*(output truncated for Discord length limit)*';
    output = output.slice(0, Math.max(0, maxLength - suffix.length)) + suffix;
  }

  return output;
}
