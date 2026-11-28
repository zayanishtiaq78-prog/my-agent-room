const backoff = [3_000, 6_000, 12_000];

export class ReviewRetry {
  private readonly failures = new Map<string, { attempts: number; next: number }>();

  canAttempt(key: string, now = Date.now()) {
    const failure = this.failures.get(key);
    return !failure || now >= failure.next;
  }

  failed(key: string, now = Date.now()) {
    const attempts = (this.failures.get(key)?.attempts ?? 0) + 1;
    const delay = backoff[attempts - 1];
    this.failures.set(key, { attempts, next: delay === undefined ? Infinity : now + delay });
    return delay === undefined;
  }

  retain(active: ReadonlySet<string>) {
    for (const key of this.failures.keys()) {
      if (!active.has(key)) this.failures.delete(key);
    }
  }

  clear(key: string) {
    this.failures.delete(key);
  }
}
