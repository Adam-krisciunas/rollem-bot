import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import {
  Events,
  MessageFlags,
  type InteractionReplyOptions,
  type MessageReplyOptions,
} from 'discord.js';
import { createDiscordBot } from '../src/bot/client.js';
import { slashCommands } from '../src/bot/commands.js';
import { RollLimiter } from '../src/bot/safety.js';
import {
  MAX_INPUT_LENGTH,
  createSequenceRng,
  cryptoRng,
  evaluateRollText,
  processDiscordMessage,
  RollError,
} from '../src/engine/index.js';

function hasFlag(payload: InteractionReplyOptions | MessageReplyOptions, flag: MessageFlags): boolean {
  const { flags } = payload;
  return Array.isArray(flags) ? flags.includes(flag) : flags === flag;
}

function offlineBot(t: TestContext) {
  const client = createDiscordBot({
    token: '', autoRegisterCommands: false, defaultRounding: 'exact', limits: {},
  });
  t.after(() => client.destroy());
  // Invoke the actual event handlers with a simulated Discord transport.
  const slashHandler = client.listeners(Events.InteractionCreate)[0] as (event: unknown) => Promise<void>;
  const messageHandler = client.listeners(Events.MessageCreate)[0] as (event: unknown) => Promise<void>;
  const slashReplies: InteractionReplyOptions[] = [];
  const chatReplies: MessageReplyOptions[] = [];
  return {
    slashReplies,
    chatReplies,
    slash: (expression: string, options: { private?: boolean; fail?: boolean; command?: string } = {}) =>
      slashHandler({
        user: { id: 'alice' },
        channelId: 'tavern',
        commandName: options.command ?? 'roll',
        isChatInputCommand: () => true,
        options: {
          getString: (key: string) => key === 'expression' ? expression : null,
          getBoolean: () => !!options.private,
        },
        reply: async (payload: InteractionReplyOptions) => {
          slashReplies.push(payload);
          if (options.fail) {
            throw Object.assign(new Error('private error marker'), {
              url: 'https://example.invalid/secret-marker',
              requestBody: payload,
              code: 50035,
              status: 400,
            });
          }
        },
      }),
    chat: (content: string, id = 'alice') => messageHandler({
      content, guild: null, channelId: 'tavern', inGuild: () => false, author: { bot: false, id },
      reply: async (payload: MessageReplyOptions) => { chatReplies.push(payload); },
    }),
  };
}

describe('Discord safety', () => {
  it('shares public chances across inline chat and /roll but keeps private GIFs ephemeral', async (t) => {
    const bot = offlineBot(t);
    t.mock.method(cryptoRng, 'nextInt', createSequenceRng([20, 30, 30, 20, 30, 30, 42]).nextInt);
    await bot.chat('attack [d20+8]');
    await bot.slash('d30', { private: true });
    await bot.slash('d30');
    await bot.slash('d20', { private: true });
    await bot.chat('d30');
    await bot.slash('d30', { private: true });
    await bot.slash('d67', { private: true });
    assert.match(bot.chatReplies[0].content!, /🔥/);
    assert.equal(bot.slashReplies[0].embeds, undefined);
    assert.equal(bot.chatReplies[1].embeds, undefined);
    assert.match(bot.slashReplies[1].content!, /👑/);
    assert.ok(!hasFlag(bot.slashReplies[1], MessageFlags.Ephemeral));
    assert.match(bot.slashReplies[3].content!, /👑/);
    for (const index of [3, 4]) {
      const reply = bot.slashReplies[index];
      assert.ok(hasFlag(reply, MessageFlags.Ephemeral));
      assert.ok(!hasFlag(reply, MessageFlags.SuppressEmbeds));
      assert.equal(reply.embeds?.length, 1);
      assert.equal(reply.components, undefined);
      assert.deepEqual(reply.allowedMentions, { parse: [], repliedUser: false });
    }
  });

  it('sends one curated chat GIF and keeps untrusted links suppressed', async (t) => {
    const bot = offlineBot(t);
    await bot.chat('d67');
    await bot.chat('d67 label https://example.invalid/ @everyone');
    assert.equal(bot.chatReplies.length, 2);
    const [regular, link] = bot.chatReplies;
    assert.equal(regular.embeds?.length, 1);
    assert.ok(!hasFlag(regular, MessageFlags.SuppressEmbeds));
    assert.doesNotMatch(regular.content!, /https?:/);
    assert.equal(regular.components, undefined);
    assert.deepEqual(regular.allowedMentions, { parse: [], repliedUser: false });
    assert.ok(hasFlag(link, MessageFlags.SuppressEmbeds));
    assert.equal(link.embeds, undefined);
    assert.doesNotMatch(link.content!, /@everyone/);
  });

  it('protects private replies, includes only safe label text, and blocks mentions', async (t) => {
    const bot = offlineBot(t);
    const expression = '1d1 hit **bold** @everyone <@123456789012345678>';
    await bot.chat(expression);
    await bot.slash(expression, { private: true });
    await bot.slash('3#1d1 hit @everyone');
    for (const payload of [...bot.chatReplies, ...bot.slashReplies]) {
      assert.deepEqual(payload.allowedMentions, { parse: [], repliedUser: false });
      assert.doesNotMatch(payload.content!, /@everyone|<@123|\*\*bold\*\*/);
      assert.ok(hasFlag(payload, MessageFlags.SuppressEmbeds));
    }
    assert.equal(bot.chatReplies.length, 1);
    assert.equal(bot.slashReplies.length, 2);
    assert.ok(hasFlag(bot.slashReplies[0], MessageFlags.Ephemeral));
    assert.ok(!hasFlag(bot.slashReplies[1], MessageFlags.Ephemeral));
  });

  it('keeps help and bounded input errors private, even for oversized input', async (t) => {
    const bot = offlineBot(t);
    await bot.slash('', { command: 'syntax' });
    await bot.slash('x'.repeat(1_900));
    await bot.slash('x'.repeat(MAX_INPUT_LENGTH + 1));
    assert.equal(bot.slashReplies.length, 3);
    assert.equal(bot.slashReplies[0].embeds?.length, 1);
    for (const reply of bot.slashReplies) {
      assert.ok(hasFlag(reply, MessageFlags.Ephemeral));
      assert.ok((reply.content?.length ?? 0) <= 510);
    }
    assert.match(bot.slashReplies[2].content!, /exceeds/);
    assert.equal(slashCommands[0].toJSON().options?.[0]?.name, 'expression');
    assert.match(JSON.stringify(slashCommands[0].toJSON()), /"max_length":2000/);
  });

  it('sends once on transport failure and logs only safe diagnostic fields', async (t) => {
    const bot = offlineBot(t);
    const log = t.mock.method(console, 'error', () => {});
    await bot.slash('1d1 private label', { private: true, fail: true });
    assert.equal(bot.slashReplies.length, 1);
    assert.deepEqual(log.mock.calls.map((c) => c.arguments), [
      ['[rollem-bot] Slash command delivery failed (HTTP 400, Discord 50035)'],
    ]);
  });

  it('shares a user limit across chat and slash rolls without counting conversation', async (t) => {
    const bot = offlineBot(t);
    for (let i = 0; i < 10; i++) await bot.chat('just talking');
    for (let i = 0; i < 9; i++) await bot.chat('1d1');
    assert.equal(bot.chatReplies.length, 8);
    await bot.slash('1d1');
    assert.match(bot.slashReplies[0].content!, /wait/);
    assert.ok(hasFlag(bot.slashReplies[0], MessageFlags.Ephemeral));
    await bot.chat('1d1', 'bob');
    assert.equal(bot.chatReplies.length, 9);
    const limiter = new RollLimiter();
    for (let i = 0; i < 8; i++) limiter.record('alice', 0);
    assert.equal(limiter.isLimited('alice', 4_999), true);
    assert.equal(limiter.isLimited('alice', 5_000), false);
  });

  it('counts failed evaluations after a soft prefix without replying to conversation', async (t) => {
    const bot = offlineBot(t);
    for (let i = 0; i < 10; i++) await bot.chat('r u coming?');
    await bot.chat('1d1');
    for (let i = 0; i < 7; i++) await bot.chat('r 1d1 / 0');
    assert.equal(bot.chatReplies.length, 1);
    await bot.slash('1d1');
    assert.match(bot.slashReplies[0].content!, /wait/);
  });
});

describe('Roll budgets', () => {
  it('shares the same allowance across repeats, lists, prefixes and brackets', () => {
    const opts = { limits: { maxWorkPerMessage: 6 } };
    assert.equal(evaluateRollText('2#2d1', opts)[0].summary?.sum, 4);
    for (const input of ['2#3d1', '3d1; 3d1', '3d1 + 3d1', '3d1 ** 2']) {
      assert.throws(() => evaluateRollText(input, opts), /too large/);
    }
    for (const input of ['3d1; 3d1', '& 3d1; 3d1', 'hit [3d1] damage [3d1]']) {
      const outcome = processDiscordMessage(input, {}, opts);
      assert.match(outcome.error!, /too large/);
      assert.deepEqual(outcome.results, []);
    }
    assert.equal(evaluateRollText('1d1', opts)[0].results[0].total, 1);
  });

  it('charges bonus faces to the same budget and checks whole roll-over batches', () => {
    assert.throws(() => evaluateRollText('1d6!', {
      rng: createSequenceRng([6, 2]), limits: { maxWorkPerMessage: 2 },
    }), /too large/);
    assert.throws(() => evaluateRollText('2d6daro', {
      rng: createSequenceRng([3, 3, 2, 5]), limits: { maxExplosions: 1 },
    }), /roll-overs/);
  });

  it('bounds parser work and keeps unexpected errors out of chat', () => {
    assert.throws(() => evaluateRollText('('.repeat(33) + '1' + ')'.repeat(33)), /parentheses/);
    assert.throws(() => evaluateRollText('1+'.repeat(130) + '1'), /tokens/);
    assert.throws(() => evaluateRollText('1'.repeat(65)), /number/);
    assert.throws(() => evaluateRollText('constructor(1)'), RollError);
    const outcome = processDiscordMessage('& 1d6', {}, {
      rng: { nextInt() { throw new Error('private failure'); } },
    });
    assert.equal(outcome.error, 'Unable to calculate this roll.');
  });
});
