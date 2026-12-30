import { cryptoRng } from './rng.js';
import {
  DEFAULT_LIMITS,
  RollError,
  type BurningWheelNode,
  type ComparisonOp,
  type DiceNode,
  type DieTerm,
  type EngineLimits,
  type EvalOptions,
  type EvalValue,
  type ExprNode,
  type ParsedRollEntry,
  type RandomSource,
  type RollEntryResult,
  type RoundingMode,
  type SingleRollResult,
} from './types.js';

interface RuntimeContext {
  rng: RandomSource;
  rounding: RoundingMode;
  limits: EngineLimits;
}

const BURNING_WHEEL_THRESHOLDS: Record<'B' | 'G' | 'W', number> = {
  B: 4,
  G: 3,
  W: 2,
};

/** Cleans IEEE-754 noise (e.g. 3.3000000000000003 -> 3.3). */
export function cleanFloat(n: number): number {
  if (!Number.isFinite(n)) {
    throw new RollError('Result is not a finite number');
  }
  const rounded = Number(n.toFixed(10));
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function applyRounding(value: number, mode: RoundingMode): number {
  const cleaned = cleanFloat(value);
  switch (mode) {
    case 'floor':
      return Math.floor(cleaned);
    case 'ceil':
      return Math.ceil(cleaned);
    case 'round':
      return Math.round(cleaned);
    case 'exact':
      return cleaned;
  }
}

export function formatNumber(n: number): string {
  const cleaned = cleanFloat(n);
  if (Number.isInteger(cleaned)) {
    return String(cleaned);
  }
  // Display up to 2 decimal places for neatness unless exact needs up to 4
  const fixed = Number(cleaned.toFixed(4));
  return String(fixed);
}

function formatDieFace(die: DieTerm): string {
  let text: string;
  if (die.isFate && !die.modified) {
    text = die.value > 0 ? '+' : die.value < 0 ? '-' : '0';
  } else {
    text = formatNumber(die.value);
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

export function formatDicePool(dice: DieTerm[], noSort: boolean): string {
  if (dice.length === 0) {
    return '[]';
  }
  const ordered = noSort
    ? dice
    : [...dice].sort((a, b) => {
        if (b.value !== a.value) return b.value - a.value;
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
): DieTerm {
  const maxFace = isFate ? 1 : sides;
  const minFace = isFate ? -1 : 1;
  const isCrit = critRange !== undefined ? rawValue >= critRange : false;
  const isMax = critRange === undefined && sides > 1 && rawValue === maxFace;
  const isMin = critRange === undefined && sides > 1 && rawValue === minFace;
  return {
    rawValue,
    value: rawValue,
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

function rollSingleFace(sides: number, isFate: boolean, rng: RandomSource): number {
  if (isFate) {
    return rng.nextInt(-1, 1);
  }
  return rng.nextInt(1, sides);
}

function evaluateDiceNode(node: DiceNode, ctx: RuntimeContext): EvalValue {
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
    return { total: 0, rendered: '[]', dice: [] };
  }

  const dice: DieTerm[] = [];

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
      let face = rollSingleFace(sides, isFate, ctx.rng);
      let isBonus = false;
      dice.push(makeDieTerm(face, sides, isFate, false, critRange));
      while (face >= threshold) {
        if (explosionCount >= ctx.limits.maxExplosions) {
          throw new RollError(`Exceeded maximum explosions (${ctx.limits.maxExplosions})`);
        }
        // Mark the die that triggered the explosion
        dice[dice.length - 1].exploded = true;
        explosionCount += 1;
        face = rollSingleFace(sides, isFate, ctx.rng);
        isBonus = true;
        dice.push(makeDieTerm(face, sides, isFate, false, critRange));
      }
      void isBonus;
    }
  } else if (aro) {
    if (sides <= 1) {
      throw new RollError(`Cannot use '${aro}' on a 1-sided die`);
    }
    let extraRolls = 0;
    let keepRolling = true;
    while (keepRolling) {
      const batch: DieTerm[] = [];
      for (let i = 0; i < count; i += 1) {
        const face = rollSingleFace(sides, isFate, ctx.rng);
        batch.push(makeDieTerm(face, sides, isFate, false, critRange));
      }
      const allSame = batch.every((d) => d.rawValue === batch[0].rawValue);
      if (allSame) {
        if (extraRolls >= ctx.limits.maxExplosions) {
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
      const face = rollSingleFace(sides, isFate, ctx.rng);
      dice.push(makeDieTerm(face, sides, isFate, false, critRange));
    }
  }

  // Apply keep/drop
  if (keepDrop) {
    const n = keepDrop.count;
    if (n < 0) {
      throw new RollError(`Keep/drop count must be non-negative (got ${n})`);
    }
    const indexed = dice.map((d, idx) => ({ idx, value: d.value }));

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

  const orderedDice =
    noSort || Boolean(aro)
      ? dice
      : [...dice].sort((a, b) => {
          if (b.value !== a.value) return b.value - a.value;
          return Number(a.dropped) - Number(b.dropped);
        });

  const total = cleanFloat(
    orderedDice.reduce((sum, d) => (d.dropped ? sum : sum + d.value), 0),
  );
  const rendered = formatDicePool(orderedDice, true);

  return { total, rendered, dice: orderedDice };
}

function evaluateBurningWheel(node: BurningWheelNode, ctx: RuntimeContext): EvalValue {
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
  const successes = kept.filter((d) => d.value >= threshold).length;
  return {
    total: successes,
    rendered: `${pool.rendered} >> ${threshold}`,
  };
}

function compareValues(op: ComparisonOp, left: number, right: number): boolean {
  switch (op) {
    case '<':
      return left < right;
    case '<=':
      return left <= right;
    case '>':
      return left > right;
    case '>=':
      return left >= right;
    case '=':
      return Math.abs(left - right) < 1e-9;
  }
}

function evaluateExpr(node: ExprNode, ctx: RuntimeContext): EvalValue {
  switch (node.type) {
    case 'number':
      return {
        total: cleanFloat(node.value),
        rendered: formatNumber(node.value),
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
      const total = node.op === '-' ? cleanFloat(-operand.total) : operand.total;
      const rendered = node.op === '-' ? `-${operand.rendered}` : operand.rendered;
      return { total, rendered };
    }

    case 'per_die': {
      const left = evaluateExpr(node.left, ctx);
      const right = evaluateExpr(node.right, ctx);
      if (!left.dice) {
        throw new RollError(`Per-die operator '${node.op}' must be applied to a dice pool`);
      }
      if (node.op === '//' && right.total === 0) {
        throw new RollError('Division by zero in per-die division');
      }

      const modifiedDice: DieTerm[] = left.dice.map((die) => {
        if (die.dropped) {
          return { ...die };
        }
        let nextVal: number;
        switch (node.op) {
          case '++':
            nextVal = cleanFloat(die.value + right.total);
            break;
          case '--':
            nextVal = cleanFloat(die.value - right.total);
            break;
          case '**':
            nextVal = applyRounding(die.value * right.total, ctx.rounding);
            break;
          case '//':
            nextVal = applyRounding(die.value / right.total, ctx.rounding);
            break;
        }
        return {
          ...die,
          value: nextVal,
          modified: true,
        };
      });

      const total = cleanFloat(
        modifiedDice.reduce((sum, d) => (d.dropped ? sum : sum + d.value), 0),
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
        node.op === '<<' ? v <= right.total : v >= right.total,
      ).length;
      return {
        total: count,
        rendered: `${left.rendered} ${node.op} ${right.rendered}`,
      };
    }

    case 'binary': {
      const left = evaluateExpr(node.left, ctx);
      const right = evaluateExpr(node.right, ctx);
      let total: number;
      let displayOp: string = node.op;
      switch (node.op) {
        case '+':
          total = cleanFloat(left.total + right.total);
          break;
        case '-':
          total = cleanFloat(left.total - right.total);
          break;
        case '*':
          total = applyRounding(left.total * right.total, ctx.rounding);
          displayOp = '×';
          break;
        case '/':
          if (right.total === 0) {
            throw new RollError('Division by zero');
          }
          total = applyRounding(left.total / right.total, ctx.rounding);
          break;
      }
      return {
        total,
        rendered: `${left.rendered} ${displayOp} ${right.rendered}`,
      };
    }

    case 'function_call': {
      const evalArgs = node.args.map((arg) => evaluateExpr(arg, ctx));
      const argTotals = evalArgs.map((a) => a.total);
      let total: number;
      switch (node.name) {
        case 'floor':
          total = Math.floor(argTotals[0]);
          break;
        case 'ceil':
          total = Math.ceil(argTotals[0]);
          break;
        case 'round':
          total = Math.round(argTotals[0]);
          break;
        case 'min':
          total = Math.min(...argTotals);
          break;
        case 'max':
          total = Math.max(...argTotals);
          break;
      }
      return {
        total: cleanFloat(total),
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
          leftTotal: left.total,
          rightTotal: right.total,
        },
      };
    }
  }
}

export function evaluateRollEntry(
  entry: ParsedRollEntry,
  options?: EvalOptions,
): RollEntryResult {
  const limits: EngineLimits = {
    ...DEFAULT_LIMITS,
    ...options?.limits,
  };
  const ctx: RuntimeContext = {
    rng: options?.rng ?? cryptoRng,
    rounding: options?.rounding ?? 'exact',
    limits,
  };

  if (entry.repeat > limits.maxRepeats) {
    throw new RollError(
      `Repeat count ${entry.repeat} exceeds maximum allowed (${limits.maxRepeats})`,
    );
  }

  const results: SingleRollResult[] = [];
  for (let i = 0; i < entry.repeat; i += 1) {
    const val = evaluateExpr(entry.expr, ctx);
    results.push({
      total: val.total,
      rendered: val.rendered,
      comparison: val.comparison,
      label: entry.label,
      rawExpression: entry.rawExpression,
    });
  }

  let summary: RollEntryResult['summary'];
  if (entry.repeat > 1) {
    const totals = results.map((r) => r.total);
    const sum = cleanFloat(totals.reduce((acc, v) => acc + v, 0));
    const average = cleanFloat(sum / totals.length);
    const min = Math.min(...totals);
    const max = Math.max(...totals);
    const hasComparisons = results.every((r) => r.comparison !== undefined);
    summary = {
      sum,
      average,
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
