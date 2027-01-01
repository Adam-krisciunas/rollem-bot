# 🎲 Rollem-Bot

A lightweight, self-hostable Discord dice-rolling bot inspired by [Rollem](https://rollem.rocks/) — built with TypeScript and `discord.js` v14, with **zero database required** and extended support for **multiplication / per-die math**, **configurable rounding**, and **multiple-roll syntax**.

See [SYNTAX.md](./SYNTAX.md) for the complete dice syntax reference.

## Test RollHut Beta on `dev`

A kept natural 20 gets 🔥. Roll `d30` in the same channel within five minutes for a shot at 👑 and the skating GIF. Rolling `d67` shows the parrot on any result. [How the roll chains work](./SYNTAX.md#5-discord-reactions)

1. Create a **separate application** in the [Discord Developer Portal](https://discord.com/developers/applications) for RollHut Beta. Enable **Message Content Intent** on its Bot page. Keep the live bot's token and application ID unchanged.
2. Invite the beta bot to a test server using the `bot` and `applications.commands` scopes. Give it View Channel, Send Messages, Read Message History and Embed Links. Keep the two bots in separate servers or channels to avoid duplicate replies.
3. On your computer or another host, select the `dev` branch. Save the beta bot's token as `DISCORD_TOKEN`, its application ID as `DISCORD_CLIENT_ID`, and your test server's ID as `DISCORD_GUILD_ID`. Use host secrets or a local `.env`. The guild setting only scopes slash command registration.
4. Run one long-lived worker with the included Dockerfile, or use Node 22 with build command `npm ci --include=dev --ignore-scripts && npm run build` and start command `npm start`. Use `/healthz` if the host requires a readiness check. The worker needs an outbound Discord connection.
5. Try `d67` for a guaranteed GIF. Run `npm test` after installing dependencies for deterministic 20:30 tests without a Discord token.

---

## Features

- **Full Rollem V1 compatibility**: `XdY`, `dY`, `d%`, `XdF` (Fate), exploding (`!`, `!Z`), keep/drop (`d`/`dl`/`dh`/`k`/`kh`/`kl`), crit-range (`cZ`), no-sort (`ns`), `daro`/`taro`/`aro`, Burning Wheel (`B`/`G`/`W` + `!`), pool counts (`<<`/`>>`), and final comparisons (`<`, `<=`, `>`, `>=`, `=`).
- **Multiplication & Rounding**:
  - Standard `*`, `×`, `/` with decimals and parentheses: `2d6 * 2`, `(1d8 + 3) * 1.5`
  - Per-die `**` and `//` alongside `++` and `--`: `4d6 ** 2`, `4d6 // 2`
  - Helper functions: `floor()`, `ceil()`, `round()`, `min()`, `max()`
  - Configurable rounding mode per `/roll` command or via `DEFAULT_ROUNDING`
- **Multiple Rolls**:
  - Repeated rolls with summary stats: `6#4d6d1`, `3x 1d20+5`, `4x(2d6+3)`
  - Multi-roll lists with labels: `1d20+5 attack; 2d6+3 slashing, 1d6 fire`
  - Multiple inline chat rolls: `I swing [1d20+5 to hit] for [2d6+3 dmg]`
- **Discord Triggers**: Just-roll mode, `[inline]` brackets, `&` / `r` / `!r` prefixes, `@mention`, Rollem's `rollem:prefix:<prefix>` role toggle, and `/roll` + `/syntax` slash commands.
- **Ultra-lightweight**: Runs in ~40–60 MB RAM, no database, cryptographically fair `crypto.randomInt` RNG, built-in `/healthz` endpoint for cloud hosting.

---

## Quick Start (1. Create Your Discord Bot)

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Open the **Bot** tab:
   - Click **Reset Token** and copy your **Bot Token** (`DISCORD_TOKEN`).
   - Under **Privileged Gateway Intents**, enable **Message Content Intent**. This client requests it at login, even if your server only uses slash commands.
3. Open **General Information** and copy your **Application ID** (`DISCORD_CLIENT_ID`).
4. Open **OAuth2 → URL Generator**:
   - Scopes: `bot`, `applications.commands`
   - Bot Permissions: `Send Messages`, `Read Message History`, `View Channels`, `Embed Links`
   - Open the generated URL to invite the bot to your Discord server.

---

## Running Locally (or Testing Without a Bot Token)

```bash
npm install
npm test      # Run all unit tests
npm run cli   # Interactive terminal REPL to try roll expressions immediately!
```

To run the Discord bot locally:

```bash
cp .env.example .env
# Edit .env and paste DISCORD_TOKEN and DISCORD_CLIENT_ID
npm run build
npm start
```

Slash commands (`/roll`, `/syntax`) register automatically on startup (`AUTO_REGISTER_COMMANDS=true`). You can also register them manually anytime with `npm run register`.

## Security and limits

- Store the bot token in a local `.env` file or your host's secret variables. Never commit it. If you expose the token, reset it in the Discord Developer Portal and update the host.
- Use `/roll` with `private` enabled for a result only you can see. Regular chat rolls are visible in the channel. Roll replies suppress mentions and link previews.
- Each running bot allows eight requests per user in a five-second window across chat and slash commands. Extra chat rolls are ignored. Slash commands get a private cooldown notice.
- Input is limited to 2,000 characters. All rolls in one message share a work limit of 10,000 by default. Each expression node, die face and per-die operation uses one unit. See [the example configuration](.env.example) for tuning.
- Use `/healthz` for readiness. It returns HTTP 200 while connected to Discord and 503 otherwise. Use `/health` to check whether the process is running.

---

## Hands-Off Always-On Hosting (Minimal Setup / No Hardware Needed)

Because this bot is stateless and uses < 64 MB of RAM, you don't need to leave your computer on. Push this folder to a GitHub repo and pick one of these low-effort hosts:

### Option A: Railway (Easiest — ~2 minutes, no CLI needed)
1. Push this repo to GitHub.
2. Create a new project on [Railway](https://railway.app/) → **Deploy from GitHub repo**.
3. Add environment variables: `DISCORD_TOKEN` and `DISCORD_CLIENT_ID`.
4. Railway detects `Dockerfile` automatically. Set the health check path to `/healthz` and run a single replica to avoid duplicate Discord replies.
5. With automatic deploys enabled, pushes to the linked branch trigger a build. A one-time deployment of a particular commit leaves the linked branch unchanged. Merge any fixes into that branch before the next push to keep them live.

### Option B: Fly.io (Very cheap / tiny 256MB always-on VM)
A ready-to-use `fly.toml` is already included:
```bash
fly launch --no-deploy
fly secrets set DISCORD_TOKEN="your_token" DISCORD_CLIENT_ID="your_client_id"
fly deploy
```

### Option C: Render (Blueprint included)
A `render.yaml` with `/healthz` health checks is included. Connect your GitHub repo on [Render](https://render.com/) as a Blueprint or Background Worker and set `DISCORD_TOKEN` and `DISCORD_CLIENT_ID`. *(Note: Render's free Web Service tier sleeps after 15 minutes of HTTP inactivity; for 24/7 Discord uptime, use a paid Background Worker, Fly.io, Railway, or a free Oracle Cloud micro VM.)*

### Option D: Docker (Any VPS / Raspberry Pi / Home Server)
```bash
docker build -t rollem-bot .
docker run -d --restart unless-stopped --env-file .env --name rollem-bot rollem-bot
```
