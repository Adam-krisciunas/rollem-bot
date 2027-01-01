import {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import {
  MAX_INPUT_LENGTH,
  evaluateRollText,
  rollErrorMessage,
  type EngineLimits,
  type RoundingMode,
} from '../engine/index.js';
import type { RollReactions, RollReply } from './reactions.js';
import { formatRollError, NO_MENTIONS } from './safety.js';

export const slashCommands = [
  new SlashCommandBuilder()
    .setName('roll')
    .setDescription('Roll dice using Rollem syntax, multiplication, and multi-roll expressions')
    .addStringOption((opt) =>
      opt
        .setName('expression')
        .setDescription('Dice expression (e.g. 2d20+5, 4d6**2, 6#4d6d1, 1d20+5 hit; 2d6+3 dmg)')
        .setMaxLength(MAX_INPUT_LENGTH)
        .setRequired(true),
    )
    .addStringOption((opt) =>
      opt
        .setName('rounding')
        .setDescription('Rounding mode for multiplication and division')
        .addChoices(
          { name: 'Exact (default)', value: 'exact' },
          { name: 'Floor (round down)', value: 'floor' },
          { name: 'Round (nearest)', value: 'round' },
          { name: 'Ceil (round up)', value: 'ceil' },
        ),
    )
    .addBooleanOption((opt) =>
      opt
        .setName('private')
        .setDescription('Only show the roll result to you (ephemeral)'),
    ),

  new SlashCommandBuilder()
    .setName('syntax')
    .setDescription('Show the dice rolling syntax cheat sheet (Rollem + Multiplication + Multi-Roll)'),
];

export interface CommandHandlerConfig {
  defaultRounding: RoundingMode;
  limits: Partial<EngineLimits>;
}

export async function handleSlashCommand(
  interaction: ChatInputCommandInteraction,
  config: CommandHandlerConfig,
  reactions: RollReactions,
): Promise<void> {
  if (interaction.commandName === 'syntax') {
    const embed = new EmbedBuilder()
      .setTitle('🎲 Dice Roll Syntax Reference')
      .setColor(0x5865f2)
      .setDescription(
        'Just type a roll in chat (e.g. `2d20+5 perception`), use `[inline rolls]`, prefix with `&` / `r `, `@mention` the bot, or use `/roll`.',
      )
      .addFields(
        {
          name: 'Basic & Rollem Dice',
          value: [
            '`4d6`, `d20`, `d%`, `4dF` — Standard, percentile, and Fate dice',
            '`4d6d1` / `4d6dl1` / `4d6dh1` — Drop lowest / highest',
            '`4d6k3` / `4d6kh3` / `4d6kl1` — Keep highest / lowest',
            '`4d6!`, `4d6!5` — Exploding dice (on max or `>= 5`)',
            '`1d20c19`, `4d6ns` — Crit range (`>= 19`) / No-sort',
            '`2d6daro`, `3d6taro`, `4d6aro` — Doubles/Triples/All-Same Roll Over',
            '`B4`, `G6!`, `W3` — Burning Wheel pools (`>> 4/3/2`)',
          ].join('\n'),
        },
        {
          name: 'Multiplication, Division & Math',
          value: [
            '`2d6 * 2`, `(1d8 + 3) * 1.5`, `2d6 × 2` — Standard multiply/divide',
            '`4d6 ** 2`, `4d6 // 2` — **Per-die** multiply/divide (each die!)',
            '`4d6 ++ 2`, `4d6 -- 1` — **Per-die** add/subtract',
            '`floor(...)`, `ceil(...)`, `round(...)`, `min(a,b)`, `max(a,b)` — Rounding & helpers',
            '`10d6 >> 4`, `10d6 << 3` — Count dice `>= 4` or `<= 3`',
            '`1d20+5 >= 15` — Target comparison (Pass/Fail)',
          ].join('\n'),
        },
        {
          name: 'Multiple Rolls',
          value: [
            '`6#4d6d1` or `6x(4d6d1)` or `3x 1d20+5` — Repeat a roll N times (with Total/Avg/Range)',
            '`1d20+5 attack; 2d6+3 damage` — Multiple labeled rolls separated by `;` or `,`',
            '`I swing [1d20+5 to hit] for [2d6+3 dmg]` — Multiple inline rolls in normal chat',
          ].join('\n'),
        },
        {
          name: 'Prefix Role (Optional)',
          value:
            'Give the bot a role named `rollem:prefix:<prefix>` (e.g. `rollem:prefix:!`) to disable bare just-roll messages while keeping `<prefix>`, `&`, `r`, `@mention`, `[inline]`, and `/roll`.',
        },
      );

    await interaction.reply({
      embeds: [embed],
      flags: MessageFlags.Ephemeral,
      allowedMentions: NO_MENTIONS,
    });
    return;
  }

  if (interaction.commandName === 'roll') {
    const expression = interaction.options.getString('expression', true);
    const selected = interaction.options.getString('rounding');
    const rounding =
      selected === 'floor' || selected === 'ceil' || selected === 'round' || selected === 'exact'
        ? selected
        : config.defaultRounding;
    let isPrivate = interaction.options.getBoolean('private') ?? false;
    let reply: RollReply;
    try {
      const results = evaluateRollText(expression, { rounding, limits: config.limits });
      reply = reactions.reply(results, {
        userId: interaction.user.id,
        channelId: interaction.channelId,
        guildId: interaction.guildId,
        private: isPrivate,
        canEmbed: !interaction.guildId || interaction.appPermissions.has(PermissionFlagsBits.EmbedLinks),
      });
      if (rounding !== 'exact') reply.content += `\n*Rounding: ${rounding}*`;
    } catch (err) {
      reply = { content: formatRollError(rollErrorMessage(err)) };
      isPrivate = true;
    }

    // A failed transport may already have acknowledged this interaction.
    // Keep the single delivery attempt outside the roll error handler.
    const flags: (MessageFlags.Ephemeral | MessageFlags.SuppressEmbeds)[] = [];
    if (isPrivate) flags.push(MessageFlags.Ephemeral);
    if (!reply.embeds) flags.push(MessageFlags.SuppressEmbeds);
    await interaction.reply({
      ...reply,
      allowedMentions: NO_MENTIONS,
      flags,
    });
  }
}
