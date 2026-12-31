import { tokenize, type Token, type TokenType } from './lexer.js';
import {
  MAX_INPUT_LENGTH,
  RollError,
  type AroKind,
  type BuiltinFunctionName,
  type ComparisonOp,
  type DiceNode,
  type ExprNode,
  type KeepDropKind,
  type ParsedRollEntry,
} from './types.js';

const FUNCTION_ALIASES = new Map<string, BuiltinFunctionName>(Object.entries({
  floor: 'floor',
  fl: 'floor',
  ceil: 'ceil',
  cl: 'ceil',
  round: 'round',
  rd: 'round',
  min: 'min',
  max: 'max',
} as const));

function parseDiceToken(raw: string): DiceNode {
  const baseMatch = /^(\d*)[dD](\d+|[fF]|%)/.exec(raw);
  if (!baseMatch) {
    throw new RollError(`Invalid dice token: ${raw}`);
  }

  const count = baseMatch[1] === '' ? 1 : Number.parseInt(baseMatch[1], 10);
  const sidesRaw = baseMatch[2];
  const isFate = sidesRaw.toLowerCase() === 'f';
  const sides = isFate ? 3 : sidesRaw === '%' ? 100 : Number.parseInt(sidesRaw, 10);

  const node: DiceNode = {
    type: 'dice',
    count,
    sides,
    isFate,
    noSort: false,
    raw,
  };

  let cursor = baseMatch[0].length;
  while (cursor < raw.length) {
    const rest = raw.slice(cursor);

    const explodeMatch = /^!(\d*)/.exec(rest);
    if (explodeMatch) {
      if (node.explode) {
        throw new RollError(`Duplicate explode modifier in '${raw}'`);
      }
      node.explode = {
        threshold: explodeMatch[1] ? Number.parseInt(explodeMatch[1], 10) : undefined,
      };
      cursor += explodeMatch[0].length;
      continue;
    }

    const aroMatch = /^(daro|taro|aro)/i.exec(rest);
    if (aroMatch) {
      const kind = aroMatch[1].toLowerCase() as AroKind;
      if (kind === 'daro' && count !== 2) {
        throw new RollError(`'daro' (Doubles And Roll Over) requires 2 dice (got ${raw})`);
      }
      if (kind === 'taro' && count !== 3) {
        throw new RollError(`'taro' (Triples And Roll Over) requires 3 dice (got ${raw})`);
      }
      if (count < 2) {
        throw new RollError(`'${kind}' requires at least 2 dice (got ${raw})`);
      }
      node.aro = kind;
      cursor += aroMatch[0].length;
      continue;
    }

    const nsMatch = /^ns/i.exec(rest);
    if (nsMatch) {
      node.noSort = true;
      cursor += nsMatch[0].length;
      continue;
    }

    const kdDirMatch = /^(kh|kl|dh|dl)(\d+)?/i.exec(rest);
    if (kdDirMatch) {
      if (node.keepDrop) {
        throw new RollError(`Multiple keep/drop modifiers in '${raw}' are not supported`);
      }
      node.keepDrop = {
        kind: kdDirMatch[1].toLowerCase() as KeepDropKind,
        count: kdDirMatch[2] ? Number.parseInt(kdDirMatch[2], 10) : 1,
      };
      cursor += kdDirMatch[0].length;
      continue;
    }

    const kdShortMatch = /^([kd])(\d+)/i.exec(rest);
    if (kdShortMatch) {
      if (node.keepDrop) {
        throw new RollError(`Multiple keep/drop modifiers in '${raw}' are not supported`);
      }
      const kind: KeepDropKind = kdShortMatch[1].toLowerCase() === 'k' ? 'kh' : 'dl';
      node.keepDrop = {
        kind,
        count: Number.parseInt(kdShortMatch[2], 10),
      };
      cursor += kdShortMatch[0].length;
      continue;
    }

    const critMatch = /^c(\d+)/i.exec(rest);
    if (critMatch) {
      node.critRange = Number.parseInt(critMatch[1], 10);
      cursor += critMatch[0].length;
      continue;
    }

    throw new RollError(`Unrecognized dice modifier in '${raw}' near '${rest}'`);
  }

  return node;
}

function parseBurningWheelToken(raw: string): ExprNode {
  const match = /^([BGW])(\d+)(!?)$/.exec(raw);
  if (!match) {
    throw new RollError(`Invalid Burning Wheel notation: ${raw}`);
  }
  return {
    type: 'burning_wheel',
    shade: match[1] as 'B' | 'G' | 'W',
    count: Number.parseInt(match[2], 10),
    open: match[3] === '!',
    raw,
  };
}

function exprContainsDice(node: ExprNode): boolean {
  switch (node.type) {
    case 'dice':
    case 'burning_wheel':
      return true;
    case 'number':
      return false;
    case 'unary':
      return exprContainsDice(node.operand);
    case 'group':
      return exprContainsDice(node.expr);
    case 'binary':
    case 'per_die':
    case 'pool_count':
    case 'comparison':
      return exprContainsDice(node.left) || exprContainsDice(node.right);
    case 'function_call':
      return node.args.some(exprContainsDice);
  }
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  consume(): Token {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) {
      this.pos += 1;
    }
    return tok;
  }

  getIndex(): number {
    return this.pos;
  }

  setIndex(index: number): void {
    this.pos = index;
  }

  match(...types: TokenType[]): Token | undefined {
    if (types.includes(this.peek().type)) {
      return this.consume();
    }
    return undefined;
  }

  parseComparison(): ExprNode {
    const left = this.parseAdditive();
    const tok = this.peek();
    if (
      tok.type === 'LT' ||
      tok.type === 'LTE' ||
      tok.type === 'GT' ||
      tok.type === 'GTE' ||
      tok.type === 'EQ'
    ) {
      this.consume();
      const right = this.parseAdditive();
      return {
        type: 'comparison',
        op: tok.value as ComparisonOp,
        left,
        right,
      };
    }
    return left;
  }

  parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.peek().type === 'PLUS' || this.peek().type === 'MINUS') {
      const saved = this.pos;
      const opTok = this.consume();
      // If `-` is followed by a trailing label word (e.g., `1d20+5 - perception`),
      // rewind so the `- perception` becomes the trailing label instead of a parse error.
      if (opTok.type === 'MINUS' && !this.canStartOperand()) {
        this.setIndex(saved);
        break;
      }
      const right = this.parseMultiplicative();
      left = {
        type: 'binary',
        op: opTok.type === 'PLUS' ? '+' : '-',
        left,
        right,
      };
    }
    return left;
  }

  parseMultiplicative(): ExprNode {
    let left = this.parsePoolCount();
    while (this.peek().type === 'STAR' || this.peek().type === 'SLASH') {
      const opTok = this.consume();
      const right = this.parsePoolCount();
      left = {
        type: 'binary',
        op: opTok.type === 'STAR' ? '*' : '/',
        left,
        right,
      };
    }
    return left;
  }

  parsePoolCount(): ExprNode {
    let left = this.parsePerDie();
    while (this.peek().type === 'COUNT_LE' || this.peek().type === 'COUNT_GE') {
      const opTok = this.consume();
      const right = this.parsePerDie();
      left = {
        type: 'pool_count',
        op: opTok.type === 'COUNT_LE' ? '<<' : '>>',
        left,
        right,
      };
    }
    return left;
  }

  parsePerDie(): ExprNode {
    let left = this.parseUnary();
    while (
      this.peek().type === 'PER_DIE_PLUS' ||
      this.peek().type === 'PER_DIE_MINUS' ||
      this.peek().type === 'PER_DIE_STAR' ||
      this.peek().type === 'PER_DIE_SLASH'
    ) {
      const opTok = this.consume();
      const right = this.parseUnary();
      left = {
        type: 'per_die',
        op: opTok.value as '++' | '--' | '**' | '//',
        left,
        right,
      };
    }
    return left;
  }

  parseUnary(): ExprNode {
    if (this.peek().type === 'PLUS' || this.peek().type === 'MINUS') {
      const opTok = this.consume();
      const operand = this.parseUnary();
      return {
        type: 'unary',
        op: opTok.type === 'PLUS' ? '+' : '-',
        operand,
      };
    }
    return this.parsePrimary();
  }

  private canStartOperand(): boolean {
    const tok = this.peek();
    if (
      tok.type === 'NUMBER' ||
      tok.type === 'DICE' ||
      tok.type === 'BURNING_WHEEL' ||
      tok.type === 'LPAREN' ||
      tok.type === 'PLUS' ||
      tok.type === 'MINUS'
    ) {
      return true;
    }
    if (tok.type === 'IDENT') {
      const fnName = FUNCTION_ALIASES.get(tok.value.toLowerCase());
      return Boolean(fnName && this.peek(1).type === 'LPAREN');
    }
    return false;
  }

  parsePrimary(): ExprNode {
    const tok = this.peek();

    if (tok.type === 'NUMBER') {
      this.consume();
      return {
        type: 'number',
        value: Number.parseFloat(tok.value),
        raw: tok.value,
      };
    }

    if (tok.type === 'DICE') {
      this.consume();
      return parseDiceToken(tok.value);
    }

    if (tok.type === 'BURNING_WHEEL') {
      this.consume();
      return parseBurningWheelToken(tok.value);
    }

    if (tok.type === 'IDENT') {
      const fnName = FUNCTION_ALIASES.get(tok.value.toLowerCase());
      if (fnName && this.peek(1).type === 'LPAREN') {
        this.consume(); // ident
        this.consume(); // (
        const args: ExprNode[] = [];
        if (this.peek().type !== 'RPAREN') {
          args.push(this.parseAdditive());
          while (this.match('COMMA')) {
            args.push(this.parseAdditive());
          }
        }
        if (!this.match('RPAREN')) {
          throw new RollError(`Missing closing ')' in ${fnName}(...)`);
        }
        if (args.length === 0) {
          throw new RollError(`Function '${fnName}' requires at least one argument`);
        }
        if ((fnName === 'floor' || fnName === 'ceil' || fnName === 'round') && args.length !== 1) {
          throw new RollError(`Function '${fnName}' expects exactly 1 argument`);
        }
        return {
          type: 'function_call',
          name: fnName,
          args,
        };
      }
    }

    if (tok.type === 'LPAREN') {
      this.consume();
      const expr = this.parseAdditive();
      if (!this.match('RPAREN')) {
        throw new RollError("Missing closing ')'");
      }
      return { type: 'group', expr };
    }

    throw new RollError(
      tok.type === 'EOF'
        ? 'Unexpected end of roll expression'
        : `Unexpected token '${tok.value}' in roll expression`,
    );
  }
}

/**
 * Extracts an optional repeat prefix at the start of an entry:
 * - Rollem style: `6#4d6d1` or `6# 4d6d1`
 * - Friendly shorthand: `3x 1d20+5` or `6x(4d6d1)` (case-insensitive `x`)
 */
function extractRepeatPrefix(raw: string): {
  repeat: number;
  repeatSyntax?: '#' | 'x';
  rest: string;
} {
  const trimmed = raw.trim();

  // Rollem N#expr
  const hashMatch = /^(\d+)\s*#\s*(.+)$/.exec(trimmed);
  if (hashMatch) {
    const repeat = Number.parseInt(hashMatch[1], 10);
    return { repeat, repeatSyntax: '#', rest: hashMatch[2].trim() };
  }

  // Friendly Nx(expr) or Nx expr (requires whitespace or opening paren after x so it never collides with identifiers)
  const xMatch = /^(\d+)[xX](?:(\s+)(.+)|(\(.+))$/.exec(trimmed);
  if (xMatch) {
    const repeat = Number.parseInt(xMatch[1], 10);
    const rest = (xMatch[3] ?? xMatch[4] ?? '').trim();
    return { repeat, repeatSyntax: 'x', rest };
  }

  return { repeat: 1, rest: trimmed };
}

/**
 * Cleans up a trailing label string (removes optional leading separators like `:`, `-`, `—`).
 */
function cleanLabel(rawLabel: string): string | undefined {
  let cleaned = rawLabel.trim();
  if (!cleaned) return undefined;
  cleaned = cleaned.replace(/^[:—–-]\s*/, '').trim();
  return cleaned || undefined;
}

/**
 * Parses a single roll entry (which may include a repeat prefix and an optional trailing label).
 *
 * Examples:
 * - `2d20+5 perception`
 * - `6#4d6d1`
 * - `3x 1d20+5 goblin attacks`
 * - `4d6**2 crit damage`
 * - `(1d8 + 3) * 1.5`
 */
export function parseRollEntry(input: string, options?: { allowLabel?: boolean }): ParsedRollEntry {
  if (input.length > MAX_INPUT_LENGTH) {
    throw new RollError(`Roll input exceeds ${MAX_INPUT_LENGTH} characters.`);
  }
  const allowLabel = options?.allowLabel ?? true;
  const trimmed = input.trim();
  if (!trimmed) {
    throw new RollError('Empty roll expression');
  }

  const { repeat, repeatSyntax, rest } = extractRepeatPrefix(trimmed);
  if (repeat <= 0) {
    throw new RollError(`Repeat count must be at least 1 (got ${repeat})`);
  }
  if (!rest) {
    throw new RollError('Missing expression after repeat prefix');
  }

  const { tokens } = tokenize(rest);
  // Bound both recursive parsing and the subsequent expression tree walk.
  if (tokens.length > 257) throw new RollError('Use at most 256 tokens per expression.');
  let depth = 0;
  for (const token of tokens) {
    if (token.type === 'LPAREN') depth++;
    if (token.type === 'RPAREN') depth--;
    if (depth > 32) throw new RollError('Use at most 32 levels of parentheses.');
    if (token.type === 'NUMBER' && token.value.length > 64) {
      throw new RollError('Use at most 64 characters per number.');
    }
  }
  const parser = new Parser(tokens);
  const expr = parser.parseComparison();

  const nextTok = parser.peek();
  let label: string | undefined;
  let exprEnd = rest.length;

  if (nextTok.type !== 'EOF') {
    if (!allowLabel) {
      throw new RollError(`Unexpected token '${nextTok.value}'`);
    }
    // Disallow stray operators or closing parens that indicate a broken formula rather than a label
    if (
      nextTok.type === 'RPAREN' ||
      nextTok.type === 'STAR' ||
      nextTok.type === 'SLASH' ||
      nextTok.type === 'PLUS' ||
      nextTok.type === 'PER_DIE_PLUS' ||
      nextTok.type === 'PER_DIE_MINUS' ||
      nextTok.type === 'PER_DIE_STAR' ||
      nextTok.type === 'PER_DIE_SLASH' ||
      nextTok.type === 'COUNT_LE' ||
      nextTok.type === 'COUNT_GE' ||
      nextTok.type === 'LT' ||
      nextTok.type === 'LTE' ||
      nextTok.type === 'GT' ||
      nextTok.type === 'GTE' ||
      nextTok.type === 'EQ'
    ) {
      throw new RollError(`Unexpected operator '${nextTok.value}' in roll expression`);
    }
    exprEnd = nextTok.start;
    label = cleanLabel(rest.slice(nextTok.start));
  }

  // Keep the separator in "3x 1d20" so the displayed header can be rolled again.
  const rawExpression = trimmed.slice(0, trimmed.length - rest.length + exprEnd).trim();
  return {
    repeat,
    repeatSyntax,
    expr,
    label,
    rawExpression,
    containsDice: exprContainsDice(expr),
  };
}

/**
 * Splits a multi-roll input string on top-level `;` or `,` (ignoring commas inside parentheses
 * such as `max(1d20, 1d20)`).
 */
export function splitMultiRollInput(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '(') {
      depth += 1;
      current += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if ((ch === ';' || ch === ',') && depth === 0) {
      if (current.trim().length > 0) {
        parts.push(current.trim());
      }
      current = '';
    } else {
      current += ch;
    }
  }

  if (current.trim().length > 0) {
    parts.push(current.trim());
  }

  return parts;
}
