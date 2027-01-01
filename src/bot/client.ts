import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Options,
  Partials,
  PermissionFlagsBits,
  REST,
  Routes,
  type Guild,
  type Message,
} from 'discord.js';
import {
  processDiscordMessage,
  type EngineLimits,
  type RoundingMode,
} from '../engine/index.js';
import { handleSlashCommand, slashCommands } from './commands.js';
import { RollReactions } from './reactions.js';
import { formatRollError, logFailure, NO_MENTIONS, RollLimiter } from './safety.js';

export interface BotConfig {
  token: string;
  clientId?: string;
  guildId?: string;
  autoRegisterCommands: boolean;
  defaultRounding: RoundingMode;
  limits: Partial<EngineLimits>;
}

const PREFIX_ROLE_MARKER = 'rollem:prefix:';

function canEmbed(message: Message): boolean {
  if (!message.inGuild()) return true;
  const me = message.guild.members.me;
  return !!me && message.channel.permissionsFor(me).has(PermissionFlagsBits.EmbedLinks);
}

/**
 * Checks if the bot has a Rollem-compatible `rollem:prefix:<prefix>` role in this guild.
 * Matches https://rollem.rocks/prefix behavior.
 */
function getGuildCustomPrefix(guild: Guild | null): string | undefined {
  if (!guild) return undefined;
  const botMember = guild.members.me;
  if (!botMember) return undefined;
  for (const role of botMember.roles.cache.values()) {
    if (role.name.toLowerCase().startsWith(PREFIX_ROLE_MARKER)) {
      const prefix = role.name.slice(PREFIX_ROLE_MARKER.length);
      if (prefix.length > 0) {
        return prefix;
      }
    }
  }
  return undefined;
}

export async function registerSlashCommands(
  token: string,
  clientId: string,
  guildId?: string,
): Promise<void> {
  const rest = new REST({ version: '10' }).setToken(token);
  const body = slashCommands.map((cmd) => cmd.toJSON());

  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    console.log(`[rollem-bot] Registered ${body.length} guild slash commands for guild ${guildId}`);
  } else {
    await rest.put(Routes.applicationCommands(clientId), { body });
    console.log(`[rollem-bot] Registered ${body.length} global slash commands`);
  }
}

export function createDiscordBot(config: BotConfig): Client {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel],
    allowedMentions: NO_MENTIONS,
    // Rolls only need the incoming message, never channel history.
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 0 }),
  });

  const limiter = new RollLimiter();
  const reactions = new RollReactions();
  client.on(Events.Error, (err) => logFailure('Discord client', err));
  client.on(Events.ShardError, (err) => logFailure('Discord gateway', err));

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`[rollem-bot] Logged in as ${readyClient.user.tag} (${readyClient.user.id})`);

    if (config.autoRegisterCommands) {
      const appId = config.clientId || readyClient.user.id;
      try {
        await registerSlashCommands(config.token, appId, config.guildId);
      } catch (err) {
        logFailure('Slash command registration', err);
      }
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    try {
      if (limiter.isLimited(interaction.user.id)) {
        await interaction.reply({
          content: 'Please wait a few seconds before rolling again.',
          allowedMentions: NO_MENTIONS,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      limiter.record(interaction.user.id);
      await handleSlashCommand(interaction, config, reactions);
    } catch (err) {
      logFailure('Slash command delivery', err);
    }
  });

  client.on(Events.MessageCreate, async (message: Message) => {
    if (message.author.bot || message.webhookId || !message.content) return;
    const userId = message.author.id;
    if (limiter.isLimited(userId)) return;

    try {
      const outcome = processDiscordMessage(
        message.content,
        { botUserId: client.user?.id, customPrefix: getGuildCustomPrefix(message.guild) },
        { rounding: config.defaultRounding, limits: config.limits },
      );
      if (!outcome.triggered) return;
      limiter.record(userId);
      if (!outcome.error && outcome.results.length === 0) return;

      const reply = outcome.error
        ? { content: formatRollError(outcome.error) }
        : reactions.reply(outcome.results, {
            userId,
            guildId: message.guildId,
            channelId: message.channelId,
            canEmbed: canEmbed(message),
          });
      await message.reply({
        ...reply,
        allowedMentions: NO_MENTIONS,
        flags: reply.embeds ? undefined : MessageFlags.SuppressEmbeds,
      });
    } catch (err) {
      logFailure('Chat roll', err);
    }
  });

  return client;
}
