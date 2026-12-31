import type { MessageMentionOptions } from 'discord.js';
import { escapeRollText } from '../engine/index.js';

export const NO_MENTIONS: MessageMentionOptions = { parse: [], repliedUser: false };

export function formatRollError(message: string): string {
  return `⚠️ ${escapeRollText(message).slice(0, 500)}`;
}

// Discord REST errors can include callback URLs, tokens and private request bodies.
// Only emit fixed operation names and numeric diagnostics.
export function logFailure(operation: string, err: unknown): void {
  const { status, code } = (err ?? {}) as { status?: unknown; code?: unknown };
  const details = [
    typeof status === 'number' ? `HTTP ${status}` : '',
    typeof code === 'number' ? `Discord ${code}` : '',
  ].filter(Boolean).join(', ');
  console.error(`[rollem-bot] ${operation} failed${details ? ' (' + details + ')' : ''}`);
}

// Keep only recent IDs and timestamps, shared across DMs, servers and slash commands.
// No timers per user. Expired entries leave in insertion order.
export class RollLimiter {
  private readonly windows = new Map<string, { until: number; count: number }>();

  constructor(private readonly burst = 8, private readonly windowMs = 5_000) {}

  isLimited(id: string, now = Date.now()): boolean {
    const entry = this.windows.get(id);
    return !!entry && entry.until > now && entry.count >= this.burst;
  }

  record(id: string, now = Date.now()): void {
    for (const [key, entry] of this.windows) {
      if (entry.until > now) break;
      this.windows.delete(key);
    }
    const current = this.windows.get(id);
    if (current) {
      current.count++;
    } else {
      if (this.windows.size >= 10_000) this.windows.delete(this.windows.keys().next().value!);
      this.windows.set(id, { until: now + this.windowMs, count: 1 });
    }
  }
}
