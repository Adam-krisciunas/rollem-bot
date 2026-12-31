import 'dotenv/config';
import { logFailure } from './bot/safety.js';
import { registerSlashCommands } from './bot/client.js';

const token = process.env.DISCORD_TOKEN?.trim();
const clientId = process.env.DISCORD_CLIENT_ID?.trim();
const guildId = process.env.DISCORD_GUILD_ID?.trim() || undefined;

if (!token || !clientId) {
  console.error(
    '[rollem-bot] DISCORD_TOKEN and DISCORD_CLIENT_ID must be set in .env to register slash commands.',
  );
  process.exit(1);
}

registerSlashCommands(token, clientId, guildId)
  .then(() => {
    console.log('[rollem-bot] Done.');
  })
  .catch((err) => {
    logFailure('Command registration', err);
    process.exit(1);
  });
