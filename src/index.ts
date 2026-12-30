import 'dotenv/config';
import { createDiscordBot } from './bot/client.js';
import { startHealthServer } from './bot/health.js';
import { DEFAULT_LIMITS, type EngineLimits, type RoundingMode } from './engine/index.js';

function parseEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseRounding(raw: string | undefined): RoundingMode {
  if (raw === 'floor' || raw === 'round' || raw === 'ceil' || raw === 'exact') {
    return raw;
  }
  return 'exact';
}

const token = process.env.DISCORD_TOKEN?.trim();
if (!token) {
  console.error(
    '[rollem-bot] Missing DISCORD_TOKEN. Copy .env.example to .env and set your bot token.',
  );
  process.exit(1);
}

const limits: EngineLimits = {
  maxDicePerRoll: parseEnvInt('MAX_DICE_PER_ROLL', DEFAULT_LIMITS.maxDicePerRoll),
  maxDieSides: parseEnvInt('MAX_DIE_SIDES', DEFAULT_LIMITS.maxDieSides),
  maxRepeats: parseEnvInt('MAX_REPEATS', DEFAULT_LIMITS.maxRepeats),
  maxRollsPerMessage: parseEnvInt('MAX_ROLLS_PER_MESSAGE', DEFAULT_LIMITS.maxRollsPerMessage),
  maxExplosions: parseEnvInt('MAX_EXPLOSIONS', DEFAULT_LIMITS.maxExplosions),
};

const client = createDiscordBot({
  token,
  clientId: process.env.DISCORD_CLIENT_ID?.trim() || undefined,
  guildId: process.env.DISCORD_GUILD_ID?.trim() || undefined,
  autoRegisterCommands: process.env.AUTO_REGISTER_COMMANDS !== 'false',
  defaultRounding: parseRounding(process.env.DEFAULT_ROUNDING?.trim()),
  limits,
});

const port = parseEnvInt('PORT', 3000);
const healthServer = startHealthServer(port, () => ({
  ready: client.isReady(),
  guilds: client.guilds.cache.size,
  uptimeSec: Math.floor(process.uptime()),
}));

function shutdown(signal: string): void {
  console.log(`[rollem-bot] Received ${signal}, shutting down cleanly...`);
  healthServer?.close();
  client.destroy();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

client.login(token).catch((err) => {
  console.error('[rollem-bot] Failed to log in to Discord:', err);
  process.exit(1);
});
