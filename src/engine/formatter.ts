import { formatNumber } from './evaluator.js';
import type { RollEntryResult, SingleRollResult } from './types.js';

const DISCORD_MAX_LENGTH = 1950;

/** Keep user-provided labels, headers and error fragments on one literal line. */
export function escapeRollText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[\\`*_~|<>\[\]]/g, '\\$&')
    .replace(/@/g, '@\u200b');
}

function formatSingleLine(result: SingleRollResult, includeLabel: boolean): string {
  const totalStr = `\` ${formatNumber(result.total)} \``;
  const labelPrefix = includeLabel && result.label ? `'${escapeRollText(result.label)}', ` : '';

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
  options?: {
    mentionUser?: string;
    maxLength?: number;
    suffixes?: ReadonlyMap<SingleRollResult, string>;
  },
): string {
  const maxLength = options?.maxLength ?? DISCORD_MAX_LENGTH;
  const sections: string[] = [];
  const line = (r: SingleRollResult, includeLabel: boolean) =>
    formatSingleLine(r, includeLabel) + (options?.suffixes?.get(r) ?? '');

  for (const entry of entries) {
    if (entry.repeat === 1) {
      sections.push(line(entry.results[0], true));
    } else {
      const headerLabel = entry.label ? ` — *${escapeRollText(entry.label)}*` : '';
      const lines: string[] = [`**${escapeRollText(entry.rawExpression)}**${headerLabel}`];
      for (const r of entry.results) {
        lines.push(`• ${line(r, false)}`);
      }
      if (entry.summary) {
        const s = entry.summary;
        const passPart =
          s.passes !== undefined ? ` • Passes: **${s.passes}/${entry.repeat}**` : '';
        const avgDisplay = formatNumber(s.average, 2);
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
