import type { APIEmbed } from 'discord.js';
import { formatRollResults, type RollEntryResult, type SingleRollResult } from '../engine/index.js';

// Klipy's small animated GIF renditions. Discord loads the images directly.
const PARROT = 'https://static2.klipy.com/ii/4493325008d34b7bf8cd6813cd5c1619/3a/c5/YDn8hbXnphxJUMGm.gif';
const SKATING = 'https://static2.klipy.com/ii/d7aec6f6f171607374b2065c836f92f4/34/32/nhBl54if.gif';
const WINDOW_MS = 5 * 60_000;
const MAX_SCOPES = 4_096;

interface RollScope {
  userId: string;
  channelId: string;
  guildId?: string | null;
  private?: boolean;
  canEmbed?: boolean;
}

interface Chances {
  expires: number;
  count: number;
}

export interface RollReply {
  content: string;
  embeds?: APIEmbed[];
}

/** One tracker per Discord client, shared by chat and /roll. */
export class RollReactions {
  private readonly pending = new Map<string, Chances[]>();

  reply(entries: RollEntryResult[], scope: RollScope, now = Date.now()): RollReply {
    // Expire inactive players in order of their most recent natural 20. No timers.
    for (const [id, chances] of this.pending) {
      if (chances[chances.length - 1].expires > now) break;
      this.pending.delete(id);
    }
    const key = `${scope.guildId ?? 'dm'}:${scope.channelId}:${scope.userId}:${!!scope.private}`;
    const queue = this.pending.get(key) ?? [];
    while (queue.length && queue[0].expires <= now) queue.shift();

    const suffixes = new Map<SingleRollResult, string>();
    let parrot = false;
    let winner = false;
    let earned = false;
    for (const entry of entries) {
      for (const result of entry.results) {
        let fire = false;
        let crown = false;
        for (const face of result.faces) {
          if (face.sides === 67) parrot = true;
          if (face.sides === 20 && face.rawValue === 20 && !face.dropped) {
            fire = earned = true;
            const last = queue.at(-1);
            if (last?.expires === now + WINDOW_MS) last.count++;
            else queue.push({ expires: now + WINDOW_MS, count: 1 });
          }
          // Spend in original draw order, even on a miss. A sorted pool or
          // keep-highest must never turn a single chance into several tries.
          if (face.sides === 30 && queue.length) {
            if (--queue[0].count === 0) queue.shift();
            if (face.rawValue === 30 && !face.dropped) crown = winner = true;
          }
        }
        if (fire || crown) suffixes.set(result, (fire ? ' 🔥' : '') + (crown ? ' 👑' : ''));
      }
    }
    if (earned || !queue.length) this.pending.delete(key);
    if (earned && queue.length) {
      if (this.pending.size >= MAX_SCOPES) this.pending.delete(this.pending.keys().next().value!);
      this.pending.set(key, queue);
    }

    const content = formatRollResults(entries, { suffixes });
    // An explicit GIF requires unsuppressed embeds. Keep suppression for
    // messages with user-supplied links, and for channels without Embed Links.
    const gif = winner ? SKATING : parrot ? PARROT : undefined;
    if (!gif || scope.canEmbed === false || /:\/\/|www\.|discord\.gg\//i.test(content)) {
      return { content };
    }
    return { content, embeds: [{ image: { url: gif } }] };
  }
}
