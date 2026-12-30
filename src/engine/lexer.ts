import { RollError } from './types.js';

export type TokenType =
  | 'NUMBER'
  | 'DICE'
  | 'BURNING_WHEEL'
  | 'IDENT'
  | 'PLUS'
  | 'MINUS'
  | 'STAR'
  | 'SLASH'
  | 'PER_DIE_PLUS'
  | 'PER_DIE_MINUS'
  | 'PER_DIE_STAR'
  | 'PER_DIE_SLASH'
  | 'COUNT_LE'
  | 'COUNT_GE'
  | 'LT'
  | 'LTE'
  | 'GT'
  | 'GTE'
  | 'EQ'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'HASH'
  | 'EOF';

export interface Token {
  type: TokenType;
  value: string;
  start: number;
  end: number;
}

const DICE_START_RE = /^(\d*)[dD](\d+|%|[fF])/;
const BURNING_WHEEL_RE = /^([BGW])(\d+)(!?)(?![a-zA-Z0-9])/;
const NUMBER_RE = /^\d+(?:\.\d+)?/;
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*/;

/**
 * Matches a chain of dice modifiers directly attached to a dice base token (no spaces).
 * Supports: !, !Z, khZ, klZ, kZ, dhZ, dlZ, dZ, cZ, ns, daro, taro, aro
 *
 * All modifiers up to the next non-word boundary (or `!`) must be valid; if an unknown
 * alphabetical tail follows (e.g. `dFire`), returns `null` when `requireCleanTail` is set.
 */
function scanDiceModifiers(input: string, pos: number): { end: number; cleanTail: boolean } {
  let cursor = pos;
  while (cursor < input.length) {
    const rest = input.slice(cursor);

    // Explode: ! or !Z
    const explodeMatch = /^!(\d*)/.exec(rest);
    if (explodeMatch) {
      cursor += explodeMatch[0].length;
      continue;
    }

    // ARO variants: daro, taro, aro
    const aroMatch = /^(daro|taro|aro)(?![a-zA-Z0-9])/i.exec(rest);
    if (aroMatch) {
      cursor += aroMatch[0].length;
      continue;
    }

    // No sort: ns (only at end or before another modifier / non-alpha)
    const nsMatch = /^ns(?=$|[^a-zA-Z0-9]|!|(?:kh|kl|dh|dl|daro|taro|aro|[kdc]\d))/i.exec(rest);
    if (nsMatch) {
      cursor += nsMatch[0].length;
      continue;
    }

    // Keep/Drop with explicit direction: khZ, klZ, dhZ, dlZ (consume all digits greedily)
    const kdDirMatch = /^(kh|kl|dh|dl)(\d*)(?=$|[^a-zA-Z0-9]|!|(?:ns|daro|taro|aro|kh|kl|dh|dl|[kdc]\d))/i.exec(
      rest,
    );
    if (kdDirMatch) {
      cursor += kdDirMatch[0].length;
      continue;
    }

    // Keep/Drop shorthand: kZ, dZ (must have digits, consume full integer greedily)
    const kdShortMatch = /^([kd])(\d+)(?=$|[^a-zA-Z0-9]|!|(?:ns|daro|taro|aro|kh|kl|dh|dl|[kdc]\d))/i.exec(
      rest,
    );
    if (kdShortMatch) {
      cursor += kdShortMatch[0].length;
      continue;
    }

    // Critrange: cZ (must have digits, consume full integer greedily)
    const critMatch = /^c(\d+)(?=$|[^a-zA-Z0-9]|!|(?:ns|daro|taro|aro|kh|kl|dh|dl|[kdc]\d))/i.exec(
      rest,
    );
    if (critMatch) {
      cursor += critMatch[0].length;
      continue;
    }

    break;
  }

  const nextCh = input[cursor];
  const cleanTail = !nextCh || !/[a-zA-Z0-9]/.test(nextCh);
  return { end: cursor, cleanTail };
}

/**
 * Tokenizes a roll expression string.
 * Unknown trailing characters (such as Discord roll labels like `2d20+5 for justice` or `1d6!🔥`)
 * stop tokenization gracefully once we encounter a character that cannot start a math/dice token,
 * returning the remaining slice index so the parser can capture it as a label.
 */
export function tokenize(input: string): { tokens: Token[]; remainderIndex: number } {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    // Skip whitespace
    if (/\s/.test(input[i])) {
      i += 1;
      continue;
    }

    const rest = input.slice(i);

    // Multi-character operators first
    if (rest.startsWith('++')) {
      tokens.push({ type: 'PER_DIE_PLUS', value: '++', start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (rest.startsWith('--')) {
      tokens.push({ type: 'PER_DIE_MINUS', value: '--', start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (rest.startsWith('**')) {
      tokens.push({ type: 'PER_DIE_STAR', value: '**', start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (rest.startsWith('//')) {
      tokens.push({ type: 'PER_DIE_SLASH', value: '//', start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (rest.startsWith('<<')) {
      tokens.push({ type: 'COUNT_LE', value: '<<', start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (rest.startsWith('>>')) {
      tokens.push({ type: 'COUNT_GE', value: '>>', start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (rest.startsWith('<=')) {
      tokens.push({ type: 'LTE', value: '<=', start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (rest.startsWith('>=')) {
      tokens.push({ type: 'GTE', value: '>=', start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (rest.startsWith('==')) {
      tokens.push({ type: 'EQ', value: '=', start: i, end: i + 2 });
      i += 2;
      continue;
    }

    // Dice notation: XdY, dY, XdF, dF, Xd%
    const diceMatch = DICE_START_RE.exec(rest);
    if (diceMatch) {
      const { end, cleanTail } = scanDiceModifiers(input, i + diceMatch[0].length);
      const isFateBase = diceMatch[2].toLowerCase() === 'f';
      // Ensure words like `dFire` or `dfgh` are not misread as Fate dice
      if (!isFateBase || cleanTail) {
        tokens.push({ type: 'DICE', value: input.slice(i, end), start: i, end });
        i = end;
        continue;
      }
    }

    // Burning Wheel notation: B4, G6!, W3 (uppercase B/G/W only to avoid English false positives like "b4")
    const bwMatch = BURNING_WHEEL_RE.exec(rest);
    if (bwMatch) {
      const end = i + bwMatch[0].length;
      tokens.push({ type: 'BURNING_WHEEL', value: bwMatch[0], start: i, end });
      i = end;
      continue;
    }

    // Number literal (integer or decimal)
    const numMatch = NUMBER_RE.exec(rest);
    if (numMatch) {
      const end = i + numMatch[0].length;
      tokens.push({ type: 'NUMBER', value: numMatch[0], start: i, end });
      i = end;
      continue;
    }

    // Single-character operators and delimiters
    const ch = input[i];
    if (ch === '+') {
      tokens.push({ type: 'PLUS', value: '+', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '-' || ch === '−') {
      tokens.push({ type: 'MINUS', value: '-', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '*' || ch === '×') {
      tokens.push({ type: 'STAR', value: ch, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '/' || ch === '÷') {
      tokens.push({ type: 'SLASH', value: ch, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '<') {
      tokens.push({ type: 'LT', value: '<', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '>') {
      tokens.push({ type: 'GT', value: '>', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '=') {
      tokens.push({ type: 'EQ', value: '=', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '#') {
      tokens.push({ type: 'HASH', value: '#', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // Identifiers (builtin function names or trailing label words)
    const identMatch = IDENT_RE.exec(rest);
    if (identMatch) {
      const end = i + identMatch[0].length;
      tokens.push({ type: 'IDENT', value: identMatch[0], start: i, end });
      i = end;
      continue;
    }

    // Anything else (punctuation like ":", emoji, quotes) starts the trailing label
    if (tokens.length === 0) {
      throw new RollError(`Unexpected character '${ch}' at position ${i + 1}`);
    }
    break;
  }

  tokens.push({ type: 'EOF', value: '', start: i, end: i });
  return { tokens, remainderIndex: i };
}
