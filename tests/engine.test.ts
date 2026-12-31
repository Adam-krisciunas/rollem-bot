import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSequenceRng,
  cryptoRng,
  evaluateRollEntry,
  evaluateRollText,
  formatRollResults,
  parseRollEntry,
  RollError,
} from '../src/engine/index.js';

describe('Rollem V1 core dice syntax', () => {
  it('draws each unseeded face from the production RNG with inclusive bounds', (t) => {
    const draw = t.mock.method(cryptoRng, 'nextInt');
    const rolls = evaluateRollText('3#1d20+10; 1d20+8; dF; d%');
    const calls = draw.mock.calls;
    assert.deepEqual(calls.map((c) => c.arguments), [
      [1, 20], [1, 20], [1, 20], [1, 20], [-1, 1], [1, 100],
    ]);
    const totals = rolls.flatMap((entry) => entry.results.map((r) => r.total));
    const bonuses = [10, 10, 10, 8, 0, 0];
    for (const [i, call] of calls.entries()) {
      const [min, max] = call.arguments;
      const face = call.result;
      assert.ok(face !== undefined && Number.isInteger(face) && face >= min && face <= max);
      assert.equal(totals[i], face + bonuses[i]);
    }
  });

  it('rolls standard XdY and dY dice', () => {
    const rng = createSequenceRng([4, 2, 6, 1]);
    const [res] = evaluateRollText('4d6', { rng });
    assert.equal(res.results[0].total, 13);
    assert.equal(res.results[0].rendered, '[**6**, 4, 2, **1**]');

    const [single] = evaluateRollText('d20', { rng: createSequenceRng([17]) });
    assert.equal(single.results[0].total, 17);
  });

  it('supports percentile d% and Fate dice dF / XdF', () => {
    const [pct] = evaluateRollText('d%', { rng: createSequenceRng([88]) });
    assert.equal(pct.results[0].total, 88);

    const [fate] = evaluateRollText('4dFns', { rng: createSequenceRng([1, 0, -1, 1]) });
    assert.equal(fate.results[0].total, 1);
    assert.equal(fate.results[0].rendered, '[**+**, 0, **-**, **+**]');
  });

  it('supports exploding dice dY!, XdY!, and XdY!Z', () => {
    const [exp] = evaluateRollText('2d6!ns', { rng: createSequenceRng([6, 4, 2]) });
    assert.equal(exp.results[0].total, 12);
    assert.ok(exp.results[0].rendered.includes('**6**!') || exp.results[0].rendered.includes('6!'));

    const [expThresh] = evaluateRollText('1d6!5ns', { rng: createSequenceRng([5, 6, 3]) });
    assert.equal(expThresh.results[0].total, 14);
  });

  it('supports keep/drop modifiers (d, dl, dh, k, kh, kl)', () => {
    const [dl] = evaluateRollText('4d6d1', { rng: createSequenceRng([3, 1, 6, 4]) });
    assert.equal(dl.results[0].total, 13);
    assert.ok(dl.results[0].rendered.includes('~~1~~'));

    const [dh] = evaluateRollText('4d6dh1', { rng: createSequenceRng([3, 1, 6, 4]) });
    assert.equal(dh.results[0].total, 8);
    assert.ok(dh.results[0].rendered.includes('~~6~~'));

    const [kh] = evaluateRollText('4d6k3', { rng: createSequenceRng([3, 1, 6, 4]) });
    assert.equal(kh.results[0].total, 13);

    const [kl] = evaluateRollText('2d20kl1', { rng: createSequenceRng([18, 7]) });
    assert.equal(kl.results[0].total, 7);
    assert.ok(kl.results[0].rendered.includes('~~18~~'));
  });

  it('supports no-sort (ns) and crit-range (cZ)', () => {
    const [ns] = evaluateRollText('3d6ns', { rng: createSequenceRng([2, 5, 3]) });
    assert.equal(ns.results[0].rendered, '[2, 5, 3]');

    const [crit] = evaluateRollText('2d20c19ns', { rng: createSequenceRng([19, 15]) });
    assert.equal(crit.results[0].rendered, '[**19**, 15]');
  });

  it('supports doubles/triples/all-same and roll over (daro, taro, aro)', () => {
    // 2d6daro: [3, 3] matches -> rolls [5, 2] -> stops, total = 13
    const [daro] = evaluateRollText('2d6daro', { rng: createSequenceRng([3, 3, 5, 2]) });
    assert.equal(daro.results[0].total, 13);

    // 3d6taro: [4, 4, 4] matches -> rolls [1, 2, 3] -> total = 18
    const [taro] = evaluateRollText('3d6taro', { rng: createSequenceRng([4, 4, 4, 1, 2, 3]) });
    assert.equal(taro.results[0].total, 18);
  });

  it('supports pool counting (<<, >>) and Burning Wheel (B, G, W, open !)', () => {
    const [ge] = evaluateRollText('5d6 >> 4', { rng: createSequenceRng([1, 4, 6, 3, 5]) });
    assert.equal(ge.results[0].total, 3);

    const [le] = evaluateRollText('5d6 << 3', { rng: createSequenceRng([1, 4, 6, 3, 5]) });
    assert.equal(le.results[0].total, 2);

    const [bwB] = evaluateRollText('B4', { rng: createSequenceRng([2, 4, 6, 3]) });
    assert.equal(bwB.results[0].total, 2); // 4 and 6 are >= 4

    const [bwG] = evaluateRollText('G3!', { rng: createSequenceRng([6, 3, 2, 5]) });
    // 6 explodes -> 3; then 2; then 5 => [6!, 3, 2, 5] => >= 3 count is 3 (6, 3, 5)
    assert.equal(bwG.results[0].total, 3);

    const [bwW] = evaluateRollText('W3', { rng: createSequenceRng([1, 2, 6]) });
    assert.equal(bwW.results[0].total, 2); // 2 and 6 are >= 2
  });

  it('supports comparisons as the outermost operator and rejects nested comparisons', () => {
    const [pass] = evaluateRollText('1d20+5 >= 15', { rng: createSequenceRng([12]) });
    assert.equal(pass.results[0].total, 17);
    assert.equal(pass.results[0].comparison?.passed, true);

    const [fail] = evaluateRollText('1d20+5 >= 20', { rng: createSequenceRng([12]) });
    assert.equal(fail.results[0].comparison?.passed, false);

    assert.throws(() => parseRollEntry('(1 < 2) * 5'), RollError);
    const valid = parseRollEntry('1 < (2 * 5)');
    const res = evaluateRollEntry(valid);
    assert.equal(res.results[0].comparison?.passed, true);
  });
});

describe('Multiplication, division, per-die operators, and rounding', () => {
  it('keeps fractions exact until floor, ceil, round or comparison', () => {
    const results = evaluateRollText(
      'floor(1 / 3 * 3); ceil(1 / 7 * 7); round(1 / 6 * 3); 1d1 / 3 * 3 >= 1',
    );
    assert.deepEqual(results.map((r) => r.results[0].total), [1, 1, 1, 1]);
    assert.equal(results[3].results[0].comparison?.passed, true);
    assert.match(formatRollResults(results), /✅ Pass/);
    assert.equal(evaluateRollText('round(-1.5)')[0].results[0].total, -1);
  });

  it('keeps close but distinct decimals on the correct side of the boundary', () => {
    const results = evaluateRollText(
      '0.1 + 0.2 = 0.3; 0.99999999999 >= 1; 1.00000000001 <= 1; 0.9999999999 = 1; ' +
      '-1 / 3 * 3 < -1; -1 / 7 * 7 > -1',
    );
    assert.deepEqual(
      results.map((r) => r.results[0].comparison?.passed),
      [true, false, false, false, false, false],
    );
    assert.match(formatRollResults(results), /0\.99999999999/);
    assert.equal(evaluateRollText('floor(0.99999999999)')[0].results[0].total, 0);
    assert.equal(evaluateRollText('ceil(1.00000000001)')[0].results[0].total, 2);
    assert.throws(() => evaluateRollText('0.99999999999999999 >= 1'), /too precise/);
  });

  it('uses exact per-die values for thresholds, sums and repeated results', () => {
    const [pool, kept, repeats] = evaluateRollText(
      '3d1 // 3 ** 3 >> 1; 4d1d1 // 3; 3#1d1 / 3 >= 1 / 3',
    );
    assert.equal(pool.results[0].total, 3);
    assert.equal(kept.results[0].total, 1);
    assert.equal(repeats.summary?.sum, 1);
    assert.equal(repeats.summary?.passes, 3);
    assert.match(formatRollResults([repeats]), /Avg: ≈0\.33/);
  });

  it('still rounds each multiply and divide when a rounding mode is explicitly selected', () => {
    const [a, b] = evaluateRollText('5 / 2 * 2; 2d1 // 3 ** 3', { rounding: 'floor' });
    assert.equal(a.results[0].total, 4);
    assert.equal(b.results[0].total, 0);
    assert.equal(evaluateRollText('0.29 * 100', { rounding: 'floor' })[0].results[0].total, 29);
    assert.throws(() => evaluateRollText('1 / (0.1 + 0.2 - 0.3)'), RollError);
  });

  it('supports standard multiplication (* and ×) and division with decimals', () => {
    const [mul] = evaluateRollText('2d6 * 2', { rng: createSequenceRng([4, 5]) });
    assert.equal(mul.results[0].total, 18);

    const [unicodeMul] = evaluateRollText('(1d8 + 3) × 1.5', { rng: createSequenceRng([4]) });
    assert.equal(unicodeMul.results[0].total, 10.5);

    const [prec] = evaluateRollText('1d6 + 2 * 3', { rng: createSequenceRng([4]) });
    assert.equal(prec.results[0].total, 10);
  });

  it('supports per-die addition (++), subtraction (--), multiplication (**), and division (//)', () => {
    const [pp] = evaluateRollText('4d6++2', { rng: createSequenceRng([1, 2, 3, 4]) });
    assert.equal(pp.results[0].total, 18);

    const [mm] = evaluateRollText('4d6--1', { rng: createSequenceRng([2, 3, 4, 5]) });
    assert.equal(mm.results[0].total, 10);

    const [mulPerDie] = evaluateRollText('4d6**2', { rng: createSequenceRng([2, 4, 5, 6]) });
    // [4, 8, 10, 12] = 34
    assert.equal(mulPerDie.results[0].total, 34);

    const [divPerDie] = evaluateRollText('4d6//2', {
      rng: createSequenceRng([1, 3, 4, 6]),
      rounding: 'floor',
    });
    // floor([0.5, 1.5, 2, 3]) = [0, 1, 2, 3] = 6
    assert.equal(divPerDie.results[0].total, 6);

    // Chained per-die + pool count: (3d6++1)**2 >> 10
    // rolls [2, 4, 5] -> ++1 => [3, 5, 6] -> **2 => [6, 10, 12] -> >>10 => 2
    const [chained] = evaluateRollText('3d6++1**2 >> 10', { rng: createSequenceRng([2, 4, 5]) });
    assert.equal(chained.results[0].total, 2);
  });

  it('supports configurable rounding modes and floor/ceil/round/min/max functions', () => {
    const [exact] = evaluateRollText('(1d8 + 3) * 1.5', {
      rng: createSequenceRng([4]),
      rounding: 'exact',
    });
    assert.equal(exact.results[0].total, 10.5);

    const [floored] = evaluateRollText('(1d8 + 3) * 1.5', {
      rng: createSequenceRng([4]),
      rounding: 'floor',
    });
    assert.equal(floored.results[0].total, 10);

    const [ceiled] = evaluateRollText('(1d8 + 3) * 1.5', {
      rng: createSequenceRng([4]),
      rounding: 'ceil',
    });
    assert.equal(ceiled.results[0].total, 11);

    const [rounded] = evaluateRollText('1d10 / 3', {
      rng: createSequenceRng([5]),
      rounding: 'round',
    });
    assert.equal(rounded.results[0].total, 2);

    const [fns] = evaluateRollText('floor((1d8 + 3) * 1.5) + max(1d6, 1d6)', {
      rng: createSequenceRng([4, 2, 5]),
    });
    assert.equal(fns.results[0].total, 15);
  });

  it('rejects division by zero and per-die ops on plain numbers', () => {
    assert.throws(() => evaluateRollText('2d6 / 0'), RollError);
    assert.throws(() => evaluateRollText('2d6 // 0'), RollError);
    assert.throws(() => evaluateRollText('0d6 // 0'), /Division by zero/);
    assert.throws(() => evaluateRollText('2d6d2 // 0'), /Division by zero/);
    assert.throws(() => evaluateRollText('5 ** 2'), RollError);
  });
});

describe('Multiple-roll syntaxes & labels', () => {
  it('supports Rollem N#expr and friendly Nx expr / Nx(expr) repeats with summary', () => {
    const [hashRepeat] = evaluateRollText('6#4d6d1 stat block', {
      rng: createSequenceRng([6, 5, 4, 1]),
    });
    assert.equal(hashRepeat.repeat, 6);
    assert.equal(hashRepeat.label, 'stat block');
    assert.equal(hashRepeat.results.length, 6);
    assert.equal(hashRepeat.results[0].total, 15);
    assert.equal(hashRepeat.summary?.sum, 90);
    assert.equal(hashRepeat.summary?.average, 15);

    const [xSpace] = evaluateRollText('3x 1d20+5 goblin attacks', {
      rng: createSequenceRng([10, 15, 2]),
    });
    assert.equal(xSpace.repeat, 3);
    assert.equal(xSpace.label, 'goblin attacks');
    assert.equal(xSpace.rawExpression, '3x 1d20+5');
    assert.equal(parseRollEntry(xSpace.rawExpression).repeat, 3);
    assert.deepEqual(
      xSpace.results.map((r) => r.total),
      [15, 20, 7],
    );
    assert.equal(xSpace.summary?.min, 7);
    assert.equal(xSpace.summary?.max, 20);

    const [xParen] = evaluateRollText('2x(2d6 * 2) crits', {
      rng: createSequenceRng([3, 4, 5, 6]),
    });
    assert.equal(xParen.repeat, 2);
    assert.equal(xParen.rawExpression, '2x(2d6 * 2)');
    assert.equal(xParen.label, 'crits');
    assert.deepEqual(
      xParen.results.map((r) => r.total),
      [14, 22],
    );
  });

  it('supports semicolon and comma separated multi-roll lists with labels without splitting function args', () => {
    const entries = evaluateRollText(
      '1d20+5 attack; 2d6+3 slashing, max(1d6, 1d6) fire',
      { rng: createSequenceRng([14, 5, 2, 1, 6]) },
    );
    assert.equal(entries.length, 3);
    assert.equal(entries[0].label, 'attack');
    assert.equal(entries[0].results[0].total, 19);
    assert.equal(entries[1].label, 'slashing');
    assert.equal(entries[1].results[0].total, 10);
    assert.equal(entries[2].label, 'fire');
    assert.equal(entries[2].results[0].total, 6);

    const formatted = formatRollResults(entries);
    assert.ok(formatted.includes("'attack'"));
    assert.ok(formatted.includes("'slashing'"));
    assert.ok(formatted.includes("'fire'"));
  });

  it('enforces safety limits on dice count, sides, repeats, and explosions', () => {
    assert.throws(() => evaluateRollText('101d6'), RollError);
    assert.throws(() => evaluateRollText('1d999999'), RollError);
    assert.throws(() => evaluateRollText('50#1d6'), RollError);
    assert.throws(() => evaluateRollText('1d6!1'), RollError);
  });
});
