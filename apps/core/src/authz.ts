export class Authorizer {
  constructor(
    private readonly users: ReadonlySet<number>,
    private readonly groups: ReadonlySet<number>,
  ) {}

  /** Sender must be an allowed user; group messages also need an allowed group. */
  isAllowed(userId: number, groupId?: number): boolean {
    if (!this.users.has(userId)) return false;
    return groupId === undefined || this.groups.has(groupId);
  }
}

export class RateLimiter {
  private readonly hits = new Map<number, number[]>();
  constructor(
    private readonly max = 5,
    private readonly windowMs = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  take(userId: number): boolean {
    const t = this.now();
    const recent = (this.hits.get(userId) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(userId, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(userId, recent);
    return true;
  }
}
