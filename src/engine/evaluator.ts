import Fraction from 'fraction.js';
import { cryptoRng } from './rng.js';
import {
  DEFAULT_LIMITS,
  RollError,
  type BinaryNode,
  type BurningWheelNode,
  type ComparisonOp,
  type DiceNode,
  type DieTerm,
  type EngineLimits,
  type EvalOptions,
  type EvalValue,
  type ExprNode,
  type ParsedRollEntry,
  type PerDieNode,
  type RandomSource,
  type RolledFace,
  type RollEntryResult,
  type RoundingMode,
  type SingleRollResult,
} from './types.js';

interface RuntimeContext {
  rng: RandomSource;
  rounding: RoundingMode;
  limits: EngineLimits;
  remainingWork: number;
  faces: RolledFace[];
}

function spendWork(ctx: RuntimeContext, units = 1): void {
  ctx.remainingWork -= units;
  if (ctx.remainingWork < 0) {
    throw new RollError('This roll is too large. Use fewer dice, operations or repeats.');
  }
}

const BURNING_WHEEL_THRESHOLDS: Record<'B' | 'G' | 'W', number> = {
  B: 4,
  G: 3,
  W: 2,
};

/** Validate the public numeric result without rounding intermediate values. */
export function cleanFloat(n: number): number {
  if (!Number.isFinite(n)) {
    throw new RollError('Result is not a finite number');
  }
  return Object.is(n, -0) ? 0 : n;
}

export function applyRounding(value: number, mode: RoundingMode): number {
  return cleanFloat(mode === 'exact' ? value : Math[mode](value));
}

function numericResult(value: Fraction): number {
  const result = cleanFloat(value.valueOf());
  // The public result is a JS number. Never turn a distinct fraction into
  // an integer (e.g. one just below a target) when converting for display.
  if (Number.isInteger(result) && !value.equals(result)) {
    throw new RollError('Result is too precise to display as a number');
  }
  return result;
}

// Keep fractions through the whole expression, including per-die chains.
// Only the configured multiply/divide modes and explicit helpers round.
function operation(
  op: BinaryNode['op'] | PerDieNode['op'],
  right: Fraction,
  mode: RoundingMode,
): (left: Fraction) => Fraction {
  if (op === '+' || op === '++') return (left) => left.add(right);
  if (op === '-' || op === '--') return (left) => left.sub(right);

  // Validate once, even for an empty pool or a pool with every die dropped.
  const divide = op === '/' || op === '//';
  if (divide && right.equals(0)) {
    throw new RollError(op === '//' ? 'Division by zero in per-die division' : 'Division by zero');
  }
  return (left) => {
    const result = divide ? left.div(right) : left.mul(right);
    return mode === 'exact' ? result : result[mode]();
  };
}

export function formatNumber(n: number, decimalPlaces = 4): string {
  const value = cleanFloat(n);
  if (Number.isInteger(value)) return String(value);
  const compact = Number(value.toFixed(decimalPlaces));
  // Don't display a near miss as the exact integer target.
  if (Number.isInteger(compact)) return String(value);
  return compact === value ? String(value) : `≈${compact}`;
}

function formatDieFace(die: DieTerm<number | Fraction>): string {
  let text: string;
  if (die.isFate && !die.modified) {
    text = die.rawValue > 0 ? '+' : die.rawValue < 0 ? '-' : '0';
  } else {
    text = formatNumber(typeof die.value === 'number' ? die.value : numericResult(die.value));
  }

  if (die.exploded) {
    text += '!';
  }

  if (die.dropped) {
    return `~~${text}~~`;
  }

  if (die.isCrit || die.isMax || die.isMin) {
    return `**${text}**`;
  }

  return text;
}

export function formatDicePool(dice: DieTerm<number | Fraction>[], noSort: boolean): string {
  if (dice.length === 0) {
    return '[]';
  }
  const ordered = noSort
    ? dice
    : [...dice].sort((a, b) => {
        const diff = Number(b.value) - Number(a.value);
        if (diff) return diff;
        return Number(a.dropped) - Number(b.dropped);
      });
  return `[${ordered.map(formatDieFace).join(', ')}]`;
}

function makeDieTerm(
  rawValue: number,
  sides: number,
  isFate: boolean,
  exploded: boolean,
  critRange?: number,
): DieTerm<Fraction> {
  const maxFace = isFate ? 1 : sides;
  const minFace = isFate ? -1 : 1;
  const isCrit = critRange !== undefined ? rawValue >= critRange : false;
  const isMax = critRange === undefined && sides > 1 && rawValue === maxFace;
  const isMin = critRange === undefined && sides > 1 && rawValue === minFace;
  return {
    rawValue,
    value: new Fraction(rawValue),
    sides,
    isFate,
    dropped: false,
    exploded,
    isCrit,
    isMin,
    isMax,
    modified: false,
  };
}

function rollSingleFace(sides: number, isFate: boolean, ctx: RuntimeContext): number {
  spendWork(ctx);
  return isFate ? ctx.rng.nextInt(-1, 1) : ctx.rng.nextInt(1, sides);
}

function evaluateDiceNode(node: DiceNode, ctx: RuntimeContext): EvalValue<Fraction> {
  const { count, sides, isFate, explode, aro, keepDrop, critRange, noSort } = node;

  if (count < 0 || count > ctx.limits.maxDicePerRoll) {
    throw new RollError(
      `Dice count ${count} out of bounds (allowed: 0–${ctx.limits.maxDicePerRoll})`,
    );
  }
  if (!isFate && (sides < 1 || sides > ctx.limits.maxDieSides)) {
    throw new RollError(
      `Die sides ${sides} out of bounds (allowed: 1–${ctx.limits.maxDieSides})`,
    );
  }

  if (count === 0) {
    return { total: new Fraction(0), rendered: '[]', dice: [] };
  }

  const dice: DieTerm<Fraction>[] = [];

  if (explode) {
    const threshold = explode.threshold ?? (isFate ? 1 : sides);
    const minFace = isFate ? -1 : 1;
    const maxFace = isFate ? 1 : sides;
    if (sides <= 1) {
      throw new RollError('Cannot use exploding dice on a 1-sided die');
    }
    if (threshold <= minFace) {
      throw new RollError(
        `Explode threshold ${threshold} must be greater than minimum die value (${minFace})`,
      );
    }
    if (threshold > maxFace) {
      throw new RollError(
        `Explode threshold ${threshold} exceeds maximum die value (${maxFace})`,
      );
    }

    let explosionCount = 0;
    for (let i = 0; i < count; i += 1) {
      let face = rollSingleFace(sides, isFate, ctx);
      dice.push(makeDieTerm(face, sides, isFate, false, critRange));
      while (face >= threshold) {
        if (explosionCount >= ctx.limits.maxExplosions) {
          throw new RollError(`Exceeded maximum explosions (${ctx.limits.maxExplosions})`);
        }
        // Mark the die that triggered the explosion
        dice[dice.length - 1].exploded = true;
        explosionCount += 1;
        face = rollSingleFace(sides, isFate, ctx);
        dice.push(makeDieTerm(face, sides, isFate, false, critRange));
      }
    }
  } else if (aro) {
    if (sides <= 1) {
      throw new RollError(`Cannot use '${aro}' on a 1-sided die`);
    }
    let extraRolls = 0;
    let keepRolling = true;
    while (keepRolling) {
      const batch: DieTerm<Fraction>[] = [];
      for (let i = 0; i < count; i += 1) {
        const face = rollSingleFace(sides, isFate, ctx);
        batch.push(makeDieTerm(face, sides, isFate, false, critRange));
      }
      const allSame = batch.every((d) => d.rawValue === batch[0].rawValue);
      if (allSame) {
        if (extraRolls + count > ctx.limits.maxExplosions) {
          throw new RollError(`Exceeded maximum '${aro}' roll-overs (${ctx.limits.maxExplosions})`);
        }
        for (const d of batch) {
          d.exploded = true;
        }
        extraRolls += count;
      } else {
        keepRolling = false;
      }
      dice.push(...batch);
    }
  } else {
    for (let i = 0; i < count; i += 1) {
      const face = rollSingleFace(sides, isFate, ctx);
      dice.push(makeDieTerm(face, sides, isFate, false, critRange));
    }
  }

  // Apply keep/drop
  if (keepDrop) {
    const n = keepDrop.count;
    if (n < 0) {
      throw new RollError(`Keep/drop count must be non-negative (got ${n})`);
    }
    const indexed = dice.map((d, idx) => ({ idx, value: d.rawValue }));

    if (keepDrop.kind === 'dl') {
      indexed.sort((a, b) => a.value - b.value || a.idx - b.idx);
      const dropCount = Math.min(n, dice.length);
      for (let i = 0; i < dropCount; i += 1) {
        dice[indexed[i].idx].dropped = true;
      }
    } else if (keepDrop.kind === 'dh') {
      indexed.sort((a, b) => b.value - a.value || a.idx - b.idx);
      const dropCount = Math.min(n, dice.length);
      for (let i = 0; i < dropCount; i += 1) {
        dice[indexed[i].idx].dropped = true;
      }
    } else if (keepDrop.kind === 'kh') {
      indexed.sort((a, b) => b.value - a.value || a.idx - b.idx);
      const keepSet = new Set(indexed.slice(0, Math.min(n, dice.length)).map((x) => x.idx));
      for (let i = 0; i < dice.length; i += 1) {
        if (!keepSet.has(i)) dice[i].dropped = true;
      }
    } else if (keepDrop.kind === 'kl') {
      indexed.sort((a, b) => a.value - b.value || a.idx - b.idx);
      const keepSet = new Set(indexed.slice(0, Math.min(n, dice.length)).map((x) => x.idx));
      for (let i = 0; i < dice.length; i += 1) {
        if (!keepSet.has(i)) dice[i].dropped = true;
      }
    }
  }

  // Record each draw just once, after keep/drop but before sorting or per-die math.
  for (const { sides, rawValue, dropped } of dice) {
    ctx.faces.push({ sides, rawValue, dropped });
  }

  const orderedDice =
    noSort || aro
      ? dice
      : [...dice].sort((a, b) => b.rawValue - a.rawValue || Number(a.dropped) - Number(b.dropped));

  // Raw faces are small integers, so only the total needs conversion here.
  const total = new Fraction(
    orderedDice.reduce((sum, d) => (d.dropped ? sum : sum + d.rawValue), 0),
  );
  const rendered = formatDicePool(orderedDice, true);

  return { total, rendered, dice: orderedDice };
}

function evaluateBurningWheel(node: BurningWheelNode, ctx: RuntimeContext): EvalValue<Fraction> {
  const threshold = BURNING_WHEEL_THRESHOLDS[node.shade];
  const diceNode: DiceNode = {
    type: 'dice',
    count: node.count,
    sides: 6,
    isFate: false,
    explode: node.open ? { threshold: 6 } : undefined,
    noSort: false,
    raw: node.open ? `${node.count}d6!` : `${node.count}d6`,
  };
  const pool = evaluateDiceNode(diceNode, ctx);
  const kept = (pool.dice ?? []).filter((d) => !d.dropped);
  const successes = kept.filter((d) => d.rawValue >= threshold).length;
  return {
    total: new Fraction(successes),
    rendered: `${pool.rendered} >> ${threshold}`,
  };
}

function compareValues(op: ComparisonOp, left: Fraction, right: Fraction): boolean {
  switch (op) {
    case '<':
      return left.lt(right);
    case '<=':
      return left.lte(right);
    case '>':
      return left.gt(right);
    case '>=':
      return left.gte(right);
    case '=':
      return left.equals(right);
  }
}

function evaluateExpr(node: ExprNode, ctx: RuntimeContext): EvalValue<Fraction> {
  spendWork(ctx);
  switch (node.type) {
    case 'number':
      return {
        total: new Fraction(node.raw),
        rendered: node.raw,
      };

    case 'dice':
      return evaluateDiceNode(node, ctx);

    case 'burning_wheel':
      return evaluateBurningWheel(node, ctx);

    case 'group': {
      const inner = evaluateExpr(node.expr, ctx);
      return {
        total: inner.total,
        rendered: `(${inner.rendered})`,
        dice: inner.dice,
      };
    }

    case 'unary': {
      const operand = evaluateExpr(node.operand, ctx);
      const total = node.op === '-' ? operand.total.neg() : operand.total;
      const rendered = node.op === '-' ? `-${operand.rendered}` : operand.rendered;
      return { total, rendered };
    }

    case 'per_die': {
      const left = evaluateExpr(node.left, ctx);
      const right = evaluateExpr(node.right, ctx);
      if (!left.dice) {
        throw new RollError(`Per-die operator '${node.op}' must be applied to a dice pool`);
      }
      spendWork(ctx, left.dice.length);
      const modify = operation(node.op, right.total, ctx.rounding);
      const modifiedDice = left.dice.map((die) => {
        if (die.dropped) return die;
        return {
          ...die,
          value: modify(die.value),
          modified: true,
        };
      });

      const total = modifiedDice.reduce(
        (sum, die) => (die.dropped ? sum : sum.add(die.value)),
        new Fraction(0),
      );
      const rendered = `${left.rendered} ${node.op} ${right.rendered} → ${formatDicePool(modifiedDice, true)}`;
      return {
        total,
        rendered,
        dice: modifiedDice,
      };
    }

    case 'pool_count': {
      const left = evaluateExpr(node.left, ctx);
      const right = evaluateExpr(node.right, ctx);
      const values = left.dice
        ? left.dice.filter((d) => !d.dropped).map((d) => d.value)
        : [left.total];
      const count = values.filter((v) =>
        node.op === '<<' ? v.lte(right.total) : v.gte(right.total),
      ).length;
      return {
        total: new Fraction(count),
        rendered: `${left.rendered} ${node.op} ${right.rendered}`,
      };
    }

    case 'binary': {
      const left = evaluateExpr(node.left, ctx);
      const right = evaluateExpr(node.right, ctx);
      const total = operation(node.op, right.total, ctx.rounding)(left.total);
      const displayOp = node.op === '*' ? '×' : node.op;
      return {
        total,
        rendered: `${left.rendered} ${displayOp} ${right.rendered}`,
      };
    }

    case 'function_call': {
      const evalArgs = node.args.map((arg) => evaluateExpr(arg, ctx));
      const argTotals = evalArgs.map((a) => a.total);
      let total: Fraction;
      switch (node.name) {
        case 'floor':
        case 'ceil':
        case 'round':
          total = argTotals[0][node.name]();
          break;
        case 'min':
          total = argTotals.reduce((a, b) => (a.lt(b) ? a : b));
          break;
        case 'max':
          total = argTotals.reduce((a, b) => (a.gt(b) ? a : b));
          break;
      }
      return {
        total,
        rendered: `${node.name}(${evalArgs.map((a) => a.rendered).join(', ')})`,
      };
    }

    case 'comparison': {
      const left = evaluateExpr(node.left, ctx);
      const right = evaluateExpr(node.right, ctx);
      const passed = compareValues(node.op, left.total, right.total);
      return {
        total: left.total,
        rendered: `${left.rendered} ${node.op} ${right.rendered}`,
        comparison: {
          op: node.op,
          passed,
          leftTotal: numericResult(left.total),
          rightTotal: numericResult(right.total),
        },
      };
    }
  }
}

export function evaluateRollEntry(
  entry: ParsedRollEntry,
  options?: EvalOptions,
): RollEntryResult {
  return evaluateRollEntries([entry], options)[0];
}

export function evaluateRollEntries(
  entries: ParsedRollEntry[],
  options?: EvalOptions,
): RollEntryResult[] {
  const limits: EngineLimits = {
    ...DEFAULT_LIMITS,
    ...options?.limits,
  };
  const ctx: RuntimeContext = {
    rng: options?.rng ?? cryptoRng,
    rounding: options?.rounding ?? 'exact',
    limits,
    remainingWork: limits.maxWorkPerMessage,
    faces: [],
  };
  return entries.map((entry) => evaluateEntry(entry, ctx));
}

function evaluateEntry(entry: ParsedRollEntry, ctx: RuntimeContext): RollEntryResult {
  const { limits } = ctx;
  if (entry.repeat > limits.maxRepeats) {
    throw new RollError(
      `Repeat count ${entry.repeat} exceeds maximum allowed (${limits.maxRepeats})`,
    );
  }

  const results: SingleRollResult[] = [];
  let sum = new Fraction(0);
  for (let i = 0; i < entry.repeat; i += 1) {
    ctx.faces = [];
    const val = evaluateExpr(entry.expr, ctx);
    if (entry.repeat > 1) sum = sum.add(val.total);
    results.push({
      total: numericResult(val.total),
      rendered: val.rendered,
      faces: ctx.faces,
      comparison: val.comparison,
      label: entry.label,
      rawExpression: entry.rawExpression,
    });
  }

  let summary: RollEntryResult['summary'];
  if (entry.repeat > 1) {
    const totals = results.map((r) => r.total);
    const min = Math.min(...totals);
    const max = Math.max(...totals);
    const hasComparisons = results.every((r) => r.comparison !== undefined);
    summary = {
      sum: numericResult(sum),
      average: numericResult(sum.div(entry.repeat)),
      min,
      max,
      passes: hasComparisons
        ? results.filter((r) => r.comparison?.passed).length
        : undefined,
    };
  }

  return {
    repeat: entry.repeat,
    results,
    label: entry.label,
    rawExpression: entry.rawExpression,
    summary,
  };
}
