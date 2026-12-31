import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSequenceRng, processDiscordMessage } from '../src/engine/index.js';

describe('Discord message trigger parsing (Rollem behavior)', () => {
  it('rolls three separate attacks and a fourth with a different bonus', () => {
    const result = processDiscordMessage('3#1d20+10; 1d20+8', {}, {
      rng: createSequenceRng([1, 20, 12, 7]),
    });
    assert.equal(result.mode, 'just-roll');
    assert.deepEqual(
      result.results.map((entry) => entry.results.map((r) => r.total)),
      [[11, 30, 22], [15]],
    );
  });

  it('triggers bare just-roll messages with labels and multi-roll lists', () => {
    const single = processDiscordMessage(
      '2d20+5 perception check',
      {},
      { rng: createSequenceRng([15, 8]) },
    );
    assert.equal(single.triggered, true);
    assert.equal(single.mode, 'just-roll');
    assert.equal(single.results[0].label, 'perception check');
    assert.equal(single.results[0].results[0].total, 28);

    const multi = processDiscordMessage(
      '1d20+5 attack; 2d6+3 damage',
      {},
      { rng: createSequenceRng([12, 4, 5]) },
    );
    assert.equal(multi.triggered, true);
    assert.equal(multi.results.length, 2);
    assert.equal(multi.results[0].results[0].total, 17);
    assert.equal(multi.results[1].results[0].total, 12);
  });

  it('triggers multiple inline bracketed rolls in normal chat', () => {
    const outcome = processDiscordMessage(
      'I swing my sword [1d20+5 to hit] and deal [2d6+4 slashing] plus [1d6 fire]!',
      {},
      { rng: createSequenceRng([18, 5, 6, 4]) },
    );
    assert.equal(outcome.triggered, true);
    assert.equal(outcome.mode, 'inline');
    assert.equal(outcome.results.length, 3);
    assert.equal(outcome.results[0].label, 'to hit');
    assert.equal(outcome.results[0].results[0].total, 23);
    assert.equal(outcome.results[1].label, 'slashing');
    assert.equal(outcome.results[1].results[0].total, 15);
    assert.equal(outcome.results[2].label, 'fire');
    assert.equal(outcome.results[2].results[0].total, 4);
  });

  it('ignores normal conversation, code blocks, markdown links, and plain numbers', () => {
    const nonRolls = [
      'hello everyone!',
      'b4 we start, grab some snacks',
      '42',
      '2026 is almost here',
      'check out [Rollem docs](https://rollem.rocks/)',
      '```2d20+5```',
      'use `4d6d1` for stats',
      'r u coming tonight?',
      'see reference [1] for details',
      'this has [spoiler] text',
    ];

    for (const msg of nonRolls) {
      const outcome = processDiscordMessage(msg);
      assert.equal(outcome.triggered, false, `Expected message to be ignored: "${msg}"`);
    }
  });

  it('respects Rollem role-based customPrefix (disables just-roll, keeps prefix, &, r, mention, inline)', () => {
    const opts = { botUserId: '123456', customPrefix: '!' };

    // Bare just-roll disabled when customPrefix is active
    const bare = processDiscordMessage('2d20+5', opts);
    assert.equal(bare.triggered, false);

    // Custom prefix works
    const prefixed = processDiscordMessage('!2d6 * 2', opts, { rng: createSequenceRng([3, 5]) });
    assert.equal(prefixed.triggered, true);
    assert.equal(prefixed.mode, 'prefix');
    assert.equal(prefixed.results[0].results[0].total, 16);

    // & and r still work
    const amp = processDiscordMessage('& 1d20+3', opts, { rng: createSequenceRng([11]) });
    assert.equal(amp.triggered, true);
    assert.equal(amp.results[0].results[0].total, 14);

    // @mention still works
    const mention = processDiscordMessage('<@123456> 3x 1d6', opts, {
      rng: createSequenceRng([2, 4, 6]),
    });
    assert.equal(mention.triggered, true);
    assert.equal(mention.mode, 'mention');
    assert.equal(mention.results[0].repeat, 3);

    // Inline brackets still work
    const inline = processDiscordMessage('attacking [1d20+5 for justice]', opts, {
      rng: createSequenceRng([19]),
    });
    assert.equal(inline.triggered, true);
    assert.equal(inline.mode, 'inline');
    assert.equal(inline.results[0].results[0].total, 24);
  });

  it('allows pure math expressions with explicit prefix (& or @mention)', () => {
    const math = processDiscordMessage('& (14 + 6) * 1.5');
    assert.equal(math.triggered, true);
    assert.equal(math.results[0].results[0].total, 30);
  });
});
