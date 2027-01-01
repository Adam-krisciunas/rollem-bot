import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RollReactions } from '../src/bot/reactions.js';
import { createSequenceRng, evaluateRollText } from '../src/engine/index.js';

const alice = { guildId: 'guild', channelId: 'tavern', userId: 'alice' };
const bob = { ...alice, userId: 'bob' };
const roll = (input: string, ...faces: number[]) =>
  evaluateRollText(input, { rng: createSequenceRng(faces) });
const natural20 = roll('d20+10', 20);
const natural30 = roll('d30', 30);

describe('20:30', () => {
  it('rewards natural faces only, independent of arithmetic, totals, labels and crit ranges', () => {
    const reactions = new RollReactions();
    const misses = roll('d20+5; d20c19; d20 ++ 1; d100; 1d1 d20', 15, 19, 19, 20, 1);
    assert.doesNotMatch(reactions.reply(misses, alice).content, /🔥/);
    assert.equal(reactions.reply(natural30, alice).embeds, undefined);
    const start = reactions.reply(natural20, alice);
    assert.equal(start.content, '` 30 ` ⟵ [**20**] + 10 🔥');
    assert.equal(start.embeds, undefined);
    const miss = reactions.reply(roll('d30+1', 29), alice);
    assert.doesNotMatch(miss.content, /👑/);
    assert.equal(miss.embeds, undefined);
    assert.equal(reactions.reply(natural30, alice).embeds, undefined);
  });

  it('handles simultaneous players and isolates channels, guilds and private rolls', () => {
    const reactions = new RollReactions();
    reactions.reply(natural20, alice);
    reactions.reply(natural20, bob);
    for (const other of [{ userId: 'eve' }, { channelId: 'thread' }, { guildId: 'other' }, { private: true }]) {
      assert.equal(reactions.reply(natural30, { ...alice, ...other }).embeds, undefined);
    }
    reactions.reply(roll('d8', 2), alice);
    for (const player of [bob, alice]) {
      const win = reactions.reply(natural30, player);
      assert.equal(win.content, '` 30 ` ⟵ [**30**] 👑');
      assert.match(win.embeds![0].image!.url, /\/34\/32\/nhBl54if\.gif$/);
      assert.equal(reactions.reply(natural30, player).embeds, undefined);
    }
  });

  it('expires each chance after five minutes without extending earlier chances', () => {
    const reactions = new RollReactions();
    reactions.reply(natural20, alice, 0);
    reactions.reply(natural20, bob, 0);
    reactions.reply(natural20, alice, 60_000);
    assert.match(reactions.reply(natural30, bob, 299_999).content, /👑/);
    assert.match(reactions.reply(natural30, alice, 300_000).content, /👑/);
    assert.equal(reactions.reply(natural30, alice, 300_001).embeds, undefined);
    reactions.reply(natural20, alice, 400_000);
    assert.equal(reactions.reply(natural30, alice, 700_000).embeds, undefined);
  });

  it('honors kept d20s, applies each modifier once and spends the first d30 before sorting', () => {
    const reactions = new RollReactions();
    assert.doesNotMatch(reactions.reply(roll('2d20kl1', 20, 2), alice).content, /🔥/);
    assert.match(reactions.reply(roll('(2d20kh1 ++ 1) + 3 >= 15', 20, 2), alice).content, /🔥/);
    assert.equal(reactions.reply(roll('2d30kh1', 3, 30), alice).embeds, undefined);
    assert.equal(reactions.reply(natural30, alice).embeds, undefined);
    reactions.reply(natural20, alice);
    assert.equal(reactions.reply(roll('2d30kl1', 30, 2), alice).embeds, undefined);
  });

  it('marks the correct lines and spends one attempt per draw in lists and repeats', () => {
    const reactions = new RollReactions();
    const { content } = reactions.reply(roll('3#1d20+10; 1d20+8', 20, 10, 20, 12), alice);
    assert.deepEqual(content.split('\n').filter(s => s.startsWith('•')).map(s => s.endsWith('🔥')),
      [true, false, true]);
    const next = reactions.reply(roll('3#d30', 12, 30, 30), alice);
    assert.equal(next.content.match(/👑/gu)?.length, 1);
    assert.equal(next.embeds?.length, 1);
    assert.equal(reactions.reply(natural30, alice).embeds, undefined);
  });
});

describe('Klipy embeds', () => {
  it('reacts to a real d67 on any face, once per reply, never a label or total', () => {
    const reactions = new RollReactions();
    for (const n of [1, 42, 67]) {
      const reply = reactions.reply(roll('d67', n), alice);
      assert.ok(reply.content.includes(`\` ${n} \``));
      assert.doesNotMatch(reply.content, /https|🔥|👑/);
      assert.match(reply.embeds![0].image!.url, /\/3a\/c5\/YDn8hbXnphxJUMGm\.gif$/);
    }
    assert.equal(reactions.reply(roll('3#d67; 2d67+4', 12), alice).embeds?.length, 1);
    assert.equal(reactions.reply(roll('1d100; 1d1+66; d6 label d67; 0d67', 67), alice).embeds, undefined);
  });

  it('gives the chain priority over d67 and cannot use a future 20 for an earlier 30', () => {
    const reactions = new RollReactions();
    assert.doesNotMatch(reactions.reply(roll('d30; d20', 30, 20), alice).content, /👑/);
    const combo = reactions.reply(roll('d67; d30', 14, 30), alice);
    assert.match(combo.content, /👑/);
    assert.equal(combo.embeds?.length, 1);
    assert.match(combo.embeds![0].image!.url, /nhBl54if\.gif$/);
  });

  it('keeps the roll visible if the channel lacks Embed Links', () => {
    const reactions = new RollReactions();
    const noImages = { ...alice, canEmbed: false };
    const parrot = reactions.reply(roll('d67', 5), noImages);
    assert.equal(parrot.embeds, undefined);
    assert.equal(parrot.content, '` 5 ` ⟵ [5]');
    reactions.reply(natural20, noImages);
    const win = reactions.reply(natural30, noImages);
    assert.match(win.content, /👑/);
    assert.equal(win.embeds, undefined);
  });
});
