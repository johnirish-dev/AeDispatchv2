// Slows password guessing: after too many wrong passwords, sign-in pauses for a while. Counted per
// username, and with a higher limit per address, because every officer at one computer shares an
// address. Kept in memory, like the sessions.

export const MAX_FAILURES = 5;
export const MAX_FAILURES_FROM_ADDRESS = 20;
export const PAUSE_MINUTES = 5;

export class LoginLimit {
  private readonly seen = new Map<string, { failures: number; until: number }>();

  constructor(private readonly now: () => number) {}

  private keys(username: string, address: string): [string, number][] {
    return [
      [`user:${username.toLowerCase().slice(0, 100)}`, MAX_FAILURES],
      [`address:${address}`, MAX_FAILURES_FROM_ADDRESS],
    ];
  }

  paused(username: string, address: string): boolean {
    return this.keys(username, address).some(([key, max]) => {
      const entry = this.seen.get(key);
      return !!entry && entry.failures >= max && entry.until > this.now();
    });
  }

  /** Counts one wrong password. True when it is the one that starts a pause. */
  failed(username: string, address: string): boolean {
    const now = this.now();
    for (const [key, entry] of this.seen) if (entry.until <= now) this.seen.delete(key);
    let starts = false;
    for (const [key, max] of this.keys(username, address)) {
      const failures = (this.seen.get(key)?.failures ?? 0) + 1;
      // forgotten after a quiet spell as long as the pause
      this.seen.set(key, { failures, until: now + PAUSE_MINUTES * 60_000 });
      if (failures === max) starts = true;
    }
    return starts;
  }

  /** A right password clears the username's count; the address count runs out on its own. */
  passed(username: string): void {
    this.seen.delete(this.keys(username, "")[0][0]);
  }
}
