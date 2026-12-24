import type { CacheStore } from './contracts/CacheStore.js'

export interface LimiterConfig {
  maxAttempts: number
  decaySeconds: number
  key: string
}

export interface NamedLimiter {
  attempt(request: unknown, callback: () => unknown | Promise<unknown>): Promise<boolean>
}

/**
 * Fixed-window rate limiter backed by cache store counters.
 *
 * The first hit of a window creates the counter with an expiry of `decaySeconds` (in the same store
 * step) and a `:timer` key holding the window's reset time in epoch milliseconds. When the window
 * has passed, both keys expire and counting starts again.
 */
export class RateLimiter {
  private readonly named = new Map<string, (request: unknown) => LimiterConfig>()

  /**
   * @param cache - Store that holds the counters.
   */
  public constructor(private readonly cache: CacheStore) {}

  /**
   * Run `callback` and count a hit unless the limit is reached.
   *
   * @param key - Limiter key.
   * @param maxAttempts - Hits allowed per window.
   * @param callback - Work to run when allowed.
   * @param decaySeconds - Window length in seconds.
   * @returns True when the callback ran, false when the limit was reached.
   */
  public async attempt(
    key: string,
    maxAttempts: number,
    callback: () => unknown | Promise<unknown>,
    decaySeconds = 60,
  ): Promise<boolean> {
    if (await this.tooManyAttempts(key, maxAttempts)) return false
    await this.hit(key, decaySeconds)
    await callback()
    return true
  }

  /**
   * Count one hit. The first hit of a window starts it; later hits never extend it.
   *
   * @param key - Limiter key.
   * @param decaySeconds - Window length in seconds.
   * @returns Hits in the current window, this one included.
   */
  public async hit(key: string, decaySeconds = 60): Promise<number> {
    const k = this.key(key)
    await this.cache.add(this.timerKey(key), Date.now() + decaySeconds * 1000, decaySeconds)
    return await this.cache.increment(k, 1, decaySeconds)
  }

  /**
   * @param key - Limiter key.
   * @returns Hits in the current window (0 when none).
   */
  public async attempts(key: string): Promise<number> {
    const v = await this.cache.get<number>(this.key(key))
    return v ?? 0
  }

  /**
   * @param key - Limiter key.
   * @param maxAttempts - Hits allowed per window.
   * @returns Hits left in the current window.
   */
  public async remaining(key: string, maxAttempts: number): Promise<number> {
    const used = await this.attempts(key)
    return Math.max(0, maxAttempts - used)
  }

  /**
   * @param key - Limiter key.
   * @returns Whole seconds until the current window ends, 0 when there is none.
   */
  public async availableIn(key: string): Promise<number> {
    const resetAt = await this.cache.get<unknown>(this.timerKey(key))
    if (typeof resetAt !== 'number') return 0
    return Math.max(0, Math.ceil((resetAt - Date.now()) / 1000))
  }

  /**
   * @param key - Limiter key.
   * @param maxAttempts - Hits allowed per window.
   * @returns True when the current window has used up its hits.
   */
  public async tooManyAttempts(key: string, maxAttempts: number): Promise<boolean> {
    return (await this.attempts(key)) >= maxAttempts
  }

  /**
   * Remove the counter and the window.
   *
   * @param key - Limiter key.
   * @returns Always true.
   */
  public async resetAttempts(key: string): Promise<boolean> {
    await this.cache.forget(this.key(key))
    await this.cache.forget(this.timerKey(key))
    return true
  }

  /**
   * Remove the counter and the window.
   *
   * @param key - Limiter key.
   */
  public async clear(key: string): Promise<void> {
    await this.cache.forgetMany([this.key(key), this.timerKey(key)])
  }

  /**
   * Define a named limiter whose key and limits are derived from each request.
   *
   * @param name - Limiter name.
   * @param callback - Returns the limiter config for a request.
   * @returns A limiter with `attempt(request, callback)`.
   */
  public for(name: string, callback: (request: unknown) => LimiterConfig): NamedLimiter {
    this.named.set(name, callback)
    return {
      attempt: async (request, cb) => {
        const cfg = callback(request)
        return await this.attempt(cfg.key, cfg.maxAttempts, cb, cfg.decaySeconds)
      },
    }
  }

  private key(key: string): string {
    return `rl:${key}`
  }

  private timerKey(key: string): string {
    return `${this.key(key)}:timer`
  }
}
