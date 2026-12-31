import { evaluateRollEntries } from './evaluator.js';
import { parseRollEntry, splitMultiRollInput } from './parser.js';
import {
  DEFAULT_LIMITS,
  MAX_INPUT_LENGTH,
  RollError,
  type EvalOptions,
  type ParsedRollEntry,
  type RollEntryResult,
} from './types.js';

export interface MessageParseOptions {
  /** Bot's Discord user ID (for @mention detection). */
  botUserId?: string;
  /**
   * Optional custom prefix configured via a `rollem:prefix:<prefix>` role.
   * When set, bare "just-roll" messages are disabled (matching Rollem's behavior),
   * while customPrefix, `&`, `r`, `@mention`, and `[inline]` rolls remain active.
   */
  customPrefix?: string;
  /** Set to false to disable bare "just-roll" messages even without a custom prefix. */
  allowJustRoll?: boolean;
}

export interface MessageRollOutcome {
  /** Whether the message triggered at least one roll (or an explicit prefixed roll error). */
  triggered: boolean;
  /** How the roll was triggered. */
  mode?: 'inline' | 'prefix' | 'mention' | 'just-roll';
  /** Evaluated roll entries. */
  results: RollEntryResult[];
  /** Present if the user explicitly invoked a roll (prefix/mention) with invalid syntax or exceeded limits. */
  error?: string;
}

/** Strips fenced code blocks and inline code spans so code snippets don't accidentally trigger rolls. */
function stripCodeBlocks(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');
}

function isSimpleLiteral(entry: ParsedRollEntry): boolean {
  return !entry.containsDice && entry.expr.type === 'number';
}

/**
 * Parses and evaluates one or more `;` or `,`-separated roll expressions from a raw command string.
 * Used directly by `/roll`, prefixed commands, and the CLI.
 */
export function evaluateRollText(
  rawInput: string,
  options?: EvalOptions,
): RollEntryResult[] {
  return evaluateRollEntries(parseRollText(rawInput, options), options);
}

function parseRollText(rawInput: string, options?: EvalOptions): ParsedRollEntry[] {
  if (rawInput.length > MAX_INPUT_LENGTH) {
    throw new RollError(`Roll input exceeds ${MAX_INPUT_LENGTH} characters.`);
  }
  const limits = { ...DEFAULT_LIMITS, ...options?.limits };
  const parts = splitMultiRollInput(rawInput);
  if (parts.length === 0) {
    throw new RollError('Please provide a dice expression to roll (e.g., `2d20+5` or `6#4d6d1`).');
  }
  if (parts.length > limits.maxRollsPerMessage) {
    throw new RollError(
      `Too many rolls in one message (${parts.length}; max ${limits.maxRollsPerMessage}).`,
    );
  }

  return parts.map((part) => parseRollEntry(part));
}

/**
 * Extracts all bracketed inline rolls `[...]` from a Discord message, skipping markdown links `[text](url)`.
 */
function extractInlineBrackets(text: string): string[] {
  const matches: string[] = [];
  const regex = /\[([^\[\]\n]+)\](?!\()/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const inner = match[1].trim();
    if (inner.length > 0) {
      matches.push(inner);
    }
  }
  return matches;
}

function tryMatchExplicitPrefix(
  trimmed: string,
  botUserId?: string,
  customPrefix?: string,
): { mode: 'mention' | 'prefix'; payload: string } | null {
  // 1. Bot @mention
  if (botUserId) {
    const mentionRe = new RegExp(`^<@!?${botUserId}>\\s+([\\s\\S]+)$`);
    const m = mentionRe.exec(trimmed);
    if (m) {
      return { mode: 'mention', payload: m[1].trim() };
    }
  }

  // 2. Custom role prefix (e.g., rollem:prefix:!)
  if (customPrefix && trimmed.startsWith(customPrefix)) {
    const payload = trimmed.slice(customPrefix.length).trim();
    if (payload.length > 0) {
      return { mode: 'prefix', payload };
    }
  }

  // 3. Built-in Rollem prefixes: `&...`, `!r ...`, `!roll ...`, `r <expr>`, or `r<digit/d>`
  if (trimmed.startsWith('&')) {
    const payload = trimmed.slice(1).trim();
    if (payload.length > 0) {
      return { mode: 'prefix', payload };
    }
  }

  const bangRoll = /^!(?:roll|r)\s+([\s\S]+)$/i.exec(trimmed);
  if (bangRoll) {
    return { mode: 'prefix', payload: bangRoll[1].trim() };
  }

  // `r 2d20+5` or `r2d20+5` or `rd20` (avoid matching normal words like "really")
  const rPrefix = /^r(?:\s+([\s\S]+)|((?:\d+[#xXdD]|[dD](?:\d+|[fF]|%)|[BGW]\d+|\()[\s\S]*))$/i.exec(
    trimmed,
  );
  if (rPrefix) {
    const payload = (rPrefix[1] ?? rPrefix[2] ?? '').trim();
    if (payload.length > 0) {
      return { mode: 'prefix', payload };
    }
  }

  return null;
}

/**
 * Inspects a raw Discord message and runs Rollem-style roll detection:
 * 1. Explicit `@Bot`, custom role prefix (`rollem:prefix:<p>`), `&`, `r`, or `!roll`
 * 2. Inline bracketed rolls `[1d20+5 to hit] for [2d6+3 dmg]`
 * 3. Bare "just-roll" messages like `2d20+5 perception` or `1d20+5 attack; 2d6+3 dmg`
 */
export function processDiscordMessage(
  content: string,
  parseOpts?: MessageParseOptions,
  evalOpts?: EvalOptions,
): MessageRollOutcome {
  // Do not scan long, unrelated Discord posts for embedded rolls.
  if (content.length > MAX_INPUT_LENGTH) return { triggered: false, results: [] };
  const cleaned = stripCodeBlocks(content).trim();
  if (!cleaned) {
    return { triggered: false, results: [] };
  }

  const limits = { ...DEFAULT_LIMITS, ...evalOpts?.limits };

  // 1. Explicit mention or prefix
  const explicit = tryMatchExplicitPrefix(
    cleaned,
    parseOpts?.botUserId,
    parseOpts?.customPrefix,
  );
  if (explicit) {
    // Keep bare `r <sentence>` errors silent so ordinary chat gets no reply.
    const isSoftRPrefix =
      explicit.mode === 'prefix' &&
      /^r\s+/i.test(cleaned) &&
      !(parseOpts?.customPrefix && cleaned.startsWith(parseOpts.customPrefix));

    let entries: ParsedRollEntry[] | undefined;
    try {
      entries = parseRollText(explicit.payload, evalOpts);
      const results = evaluateRollEntries(entries, evalOpts);
      return { triggered: true, mode: explicit.mode, results };
    } catch (err) {
      if (isSoftRPrefix) {
        // Count an evaluated roll against the user limit even if it ran out of work.
        return { triggered: entries !== undefined, results: [] };
      }
      const message = rollErrorMessage(err);
      return { triggered: true, mode: explicit.mode, results: [], error: message };
    }
  }

  // 2. Inline bracketed rolls `[...]` (works even when prefix role is active)
  const brackets = extractInlineBrackets(cleaned);
  if (brackets.length > 0) {
    const inlineEntries: ParsedRollEntry[] = [];
    for (const chunk of brackets) {
      const parts = splitMultiRollInput(chunk);
      for (const part of parts) {
        try {
          const parsed = parseRollEntry(part);
          // Skip bare numbers like `[1]` or `[2026]` inside brackets so citations don't trigger
          if (isSimpleLiteral(parsed)) {
            continue;
          }
          inlineEntries.push(parsed);
        } catch {
          // Non-roll bracketed text like `[spoiler]` is ignored silently
        }
      }
    }

    if (inlineEntries.length > 0) {
      if (inlineEntries.length > limits.maxRollsPerMessage) {
        return {
          triggered: true,
          mode: 'inline',
          results: [],
          error: `Too many inline rolls in one message (${inlineEntries.length}; max ${limits.maxRollsPerMessage}).`,
        };
      }
      try {
        const results = evaluateRollEntries(inlineEntries, evalOpts);
        return { triggered: true, mode: 'inline', results };
      } catch (err) {
        return {
          triggered: true,
          mode: 'inline',
          results: [],
          error: rollErrorMessage(err),
        };
      }
    }
  }

  // 3. Bare "just-roll" mode (disabled if a custom prefix role is configured)
  const allowJustRoll =
    parseOpts?.allowJustRoll !== undefined
      ? parseOpts.allowJustRoll
      : !parseOpts?.customPrefix;

  if (!allowJustRoll) {
    return { triggered: false, results: [] };
  }

  // Don't trigger just-roll on multiline paragraphs unless only single line
  if (cleaned.includes('\n')) {
    return { triggered: false, results: [] };
  }

  // Must start with something that could legitimately begin a dice roll
  // (digit, d/D, B/G/W, (, or builtin function name)
  if (!/^(?:\d|[dD](?:\d+|[fF]|%)|[BGW]\d+|\(|(?:floor|ceil|round|fl|cl|rd|min|max)\s*\()/.test(cleaned)) {
    return { triggered: false, results: [] };
  }

  const parts = splitMultiRollInput(cleaned);
  if (parts.length === 0 || parts.length > limits.maxRollsPerMessage) {
    return { triggered: false, results: [] };
  }

  const parsedEntries: ParsedRollEntry[] = [];
  for (const part of parts) {
    try {
      const parsed = parseRollEntry(part);
      // In bare just-roll mode, require at least one die in the first roll
      // (and don't roll plain numbers like "42" or "2026, hello")
      if (!parsed.containsDice) {
        return { triggered: false, results: [] };
      }
      parsedEntries.push(parsed);
    } catch {
      return { triggered: false, results: [] };
    }
  }

  try {
    const results = evaluateRollEntries(parsedEntries, evalOpts);
    return { triggered: true, mode: 'just-roll', results };
  } catch (err) {
    return {
      triggered: true,
      mode: 'just-roll',
      results: [],
      error: rollErrorMessage(err),
    };
  }
}

export function rollErrorMessage(error: unknown): string {
  return error instanceof RollError ? error.message : 'Unable to calculate this roll.';
}
