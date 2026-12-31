import 'dotenv/config';
import { createDiscordBot } from './bot/client.js';
import { startHealthServer } from './bot/health.js';
import { logFailure } from './bot/safety.js';
import { DEFAULT_LIMITS, type EngineLimits, type RoundingMode } from './engine/index.js';

function parseEnvInt(name: string, fallback: number, max: number, min = 1): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    console.error(`[rollem-bot] ${name} must be an integer from ${min} to ${max}.`);
    process.exit(1);
  }
  return parsed;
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
  maxDicePerRoll: parseEnvInt('MAX_DICE_PER_ROLL', DEFAULT_LIMITS.maxDicePerRoll, 1_000),
  maxDieSides: parseEnvInt('MAX_DIE_SIDES', DEFAULT_LIMITS.maxDieSides, 1_000_000_000),
  maxRepeats: parseEnvInt('MAX_REPEATS', DEFAULT_LIMITS.maxRepeats, 100),
  maxRollsPerMessage: parseEnvInt('MAX_ROLLS_PER_MESSAGE', DEFAULT_LIMITS.maxRollsPerMessage, 100),
  maxExplosions: parseEnvInt('MAX_EXPLOSIONS', DEFAULT_LIMITS.maxExplosions, 1_000, 0),
  maxWorkPerMessage: parseEnvInt('MAX_WORK_PER_MESSAGE', DEFAULT_LIMITS.maxWorkPerMessage, 50_000),
};

const client = createDiscordBot({
  token,
  clientId: process.env.DISCORD_CLIENT_ID?.trim() || undefined,
  guildId: process.env.DISCORD_GUILD_ID?.trim() || undefined,
  autoRegisterCommands: process.env.AUTO_REGISTER_COMMANDS !== 'false',
  defaultRounding: parseRounding(process.env.DEFAULT_ROUNDING?.trim()),
  limits,
});

const port = parseEnvInt('PORT', 3000, 65_535, 0);
const healthServer = startHealthServer(port, () => client.isReady());

function shutdown(signal: string): void {
  console.log(`[rollem-bot] Received ${signal}, shutting down cleanly...`);
  healthServer?.close();
  client.destroy();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

client.login(token).catch((err) => {
  logFailure('Discord login', err);
  process.exit(1);
});
