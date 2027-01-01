export type RoundingMode = 'exact' | 'floor' | 'round' | 'ceil';

export const MAX_INPUT_LENGTH = 2_000;

export interface EngineLimits {
  maxDicePerRoll: number;
  maxDieSides: number;
  maxRepeats: number;
  maxRollsPerMessage: number;
  maxExplosions: number;
  /** Expression nodes, die draws and per-die transformations across a message. */
  maxWorkPerMessage: number;
}

export const DEFAULT_LIMITS: EngineLimits = {
  maxDicePerRoll: 100,
  maxDieSides: 10_000,
  maxRepeats: 30,
  maxRollsPerMessage: 20,
  maxExplosions: 100,
  maxWorkPerMessage: 10_000,
};

export interface RandomSource {
  /** Returns a uniform integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number;
}

export interface EvalOptions {
  rng?: RandomSource;
  rounding?: RoundingMode;
  limits?: Partial<EngineLimits>;
}

// ---------------------------------------------------------------------------
// AST Nodes
// ---------------------------------------------------------------------------

export interface NumberNode {
  type: 'number';
  value: number;
  raw: string;
}

export type KeepDropKind = 'kh' | 'kl' | 'dh' | 'dl';
export type AroKind = 'daro' | 'taro' | 'aro';

export interface DiceNode {
  type: 'dice';
  count: number;
  sides: number;
  isFate: boolean;
  explode?: {
    threshold?: number;
  };
  aro?: AroKind;
  keepDrop?: {
    kind: KeepDropKind;
    count: number;
  };
  critRange?: number;
  noSort: boolean;
  raw: string;
}

export interface BurningWheelNode {
  type: 'burning_wheel';
  shade: 'B' | 'G' | 'W';
  count: number;
  open: boolean;
  raw: string;
}

export interface UnaryNode {
  type: 'unary';
  op: '+' | '-';
  operand: ExprNode;
}

export interface BinaryNode {
  type: 'binary';
  op: '+' | '-' | '*' | '/';
  left: ExprNode;
  right: ExprNode;
}

export interface PerDieNode {
  type: 'per_die';
  op: '++' | '--' | '**' | '//';
  left: ExprNode;
  right: ExprNode;
}

export interface PoolCountNode {
  type: 'pool_count';
  op: '<<' | '>>';
  left: ExprNode;
  right: ExprNode;
}

export type ComparisonOp = '<' | '<=' | '>' | '>=' | '=';

export interface ComparisonNode {
  type: 'comparison';
  op: ComparisonOp;
  left: ExprNode;
  right: ExprNode;
}

export type BuiltinFunctionName = 'floor' | 'ceil' | 'round' | 'min' | 'max';

export interface FunctionCallNode {
  type: 'function_call';
  name: BuiltinFunctionName;
  args: ExprNode[];
}

export interface GroupNode {
  type: 'group';
  expr: ExprNode;
}

export type ExprNode =
  | NumberNode
  | DiceNode
  | BurningWheelNode
  | UnaryNode
  | BinaryNode
  | PerDieNode
  | PoolCountNode
  | ComparisonNode
  | FunctionCallNode
  | GroupNode;

export interface ParsedRollEntry {
  repeat: number;
  repeatSyntax?: '#' | 'x';
  expr: ExprNode;
  label?: string;
  rawExpression: string;
  containsDice: boolean;
}

// ---------------------------------------------------------------------------
// Evaluation Results
// ---------------------------------------------------------------------------

export interface DieTerm<T = number> {
  /** Original face rolled (before per-die math). */
  rawValue: number;
  /** Effective value after any per-die math (++, --, **, //). */
  value: T;
  sides: number;
  isFate: boolean;
  dropped: boolean;
  exploded: boolean;
  isCrit: boolean;
  isMin: boolean;
  isMax: boolean;
  /** True if per-die arithmetic modified this die's value. */
  modified: boolean;
}

export interface ComparisonOutcome {
  op: ComparisonOp;
  passed: boolean;
  leftTotal: number;
  rightTotal: number;
}

export interface EvalValue<T = number> {
  total: T;
  rendered: string;
  /** Present when this value represents a dice pool (so ++/--/**/// and <</>> can inspect individual dice). */
  dice?: DieTerm<T>[];
  comparison?: ComparisonOutcome;
}

export type RolledFace = Pick<DieTerm, 'sides' | 'rawValue' | 'dropped'>;

export interface SingleRollResult {
  total: number;
  rendered: string;
  /** Original draws in evaluation order, before arithmetic or display sorting. */
  faces: readonly RolledFace[];
  comparison?: ComparisonOutcome;
  label?: string;
  rawExpression: string;
}

export interface RollEntryResult {
  repeat: number;
  results: SingleRollResult[];
  label?: string;
  rawExpression: string;
  summary?: {
    sum: number;
    average: number;
    min: number;
    max: number;
    passes?: number;
  };
}

export class RollError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RollError';
  }
}
