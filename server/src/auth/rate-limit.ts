import type { Request, Response, NextFunction } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window rate limiter.
 *
 * Applied to authentication endpoints to slow down password guessing.
 * The window is short and the counters are held in memory, which keeps
 * the overhead negligible on a small VPS.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Removes expired buckets so the map does not grow without bound. */
  private prune(): void {
    const now = Date.now();
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }

  check(key: string): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const now = Date.now();
    if (this.buckets.size > 5000) this.prune();
    if (this.buckets.size >= 10_000 && !this.buckets.has(key)) {
      return { allowed: false, remaining: 0, retryAfterSeconds: 60 };
    }

    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, remaining: this.limit - 1, retryAfterSeconds: 0 };
    }

    bucket.count += 1;
    if (bucket.count > this.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000),
      };
    }

    return {
      allowed: true,
      remaining: this.limit - bucket.count,
      retryAfterSeconds: 0,
    };
  }
}

/**
 * Builds an Express middleware that rate limits by client address.
 *
 * When `trustProxy` is enabled the forwarded address is used, because
 * the panel normally sits behind a reverse proxy.
 */
export function rateLimit(limiter: RateLimiter, trustProxy: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const forwarded = trustProxy ? req.headers['x-forwarded-for'] : undefined;
    const address =
      (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined) ??
      req.socket.remoteAddress ??
      'unknown';

    const key = `${req.baseUrl}${req.path}:${address}`;
    const result = limiter.check(key);

    res.setHeader('X-RateLimit-Limit', String(limiter.limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, result.remaining)));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({
        error: 'rate_limited',
        message: 'Too many attempts. Please wait before trying again.',
      });
      return;
    }

    next();
  };
}
