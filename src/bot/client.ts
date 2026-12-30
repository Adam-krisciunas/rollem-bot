import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  type Guild,
  type Message,
} from 'discord.js';
import {
  formatRollResults,
  processDiscordMessage,
  type EngineLimits,
  type RoundingMode,
} from '../engine/index.js';
import { handleSlashCommand, slashCommands } from './commands.js';

export interface BotConfig {
  token: string;
  clientId?: string;
  guildId?: string;
  autoRegisterCommands: boolean;
  defaultRounding: RoundingMode;
  limits: Partial<EngineLimits>;
}

const PREFIX_ROLE_MARKER = 'rollem:prefix:';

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
  });

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`[rollem-bot] Logged in as ${readyClient.user.tag} (${readyClient.user.id})`);

    if (config.autoRegisterCommands) {
      const appId = config.clientId || readyClient.user.id;
      try {
        await registerSlashCommands(config.token, appId, config.guildId);
      } catch (err) {
        console.error('[rollem-bot] Failed to auto-register slash commands:', err);
      }
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    try {
      await handleSlashCommand(interaction, {
        defaultRounding: config.defaultRounding,
        limits: config.limits,
      });
    } catch (err) {
      console.error('[rollem-bot] Error handling slash command:', err);
      const replyPayload = {
        content: '⚠️ Something went wrong while processing that command.',
        ephemeral: true,
      };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(replyPayload).catch(() => {});
      } else {
        await interaction.reply(replyPayload).catch(() => {});
      }
    }
  });

  client.on(Events.MessageCreate, async (message: Message) => {
    if (message.author.bot) return;
    if (!message.content) return;

    const customPrefix = getGuildCustomPrefix(message.guild);
    const outcome = processDiscordMessage(
      message.content,
      {
        botUserId: client.user?.id,
        customPrefix,
      },
      {
        rounding: config.defaultRounding,
        limits: config.limits,
      },
    );

    if (!outcome.triggered) return;

    try {
      if (outcome.error) {
        await message.reply({
          content: `⚠️ ${outcome.error}`,
          allowedMentions: { repliedUser: false },
        });
        return;
      }

      if (outcome.results.length === 0) return;

      const replyText = formatRollResults(outcome.results);
      await message.reply({
        content: replyText,
        allowedMentions: { repliedUser: false },
      });
    } catch (err) {
      console.error('[rollem-bot] Failed to reply to message:', err);
    }
  });

  return client;
}
