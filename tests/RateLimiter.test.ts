import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { MemoryStore } from '../src/drivers/MemoryStore.js'
import { RateLimiter } from '../src/RateLimiter.js'

import {
  PAST_WINDOW_MS,
  sleep,
  type StoreHandle,
  storeFactories,
} from './support/storeFactories.js'

describe('RateLimiter', () => {
  test('tooManyAttempts becomes true when exceeded', async () => {
    const store = new MemoryStore({ sweepInterval: 60_000 })
    const rl = new RateLimiter(store)
    await rl.hit('login:user:1', 60)
    await rl.hit('login:user:1', 60)
    expect(await rl.tooManyAttempts('login:user:1', 2)).toBe(true)
    store.stopSweep()
  })

  test('attempt runs callback when within limit', async () => {
    const store = new MemoryStore({ sweepInterval: 60_000 })
    const rl = new RateLimiter(store)
    let ran = 0
    const ok = await rl.attempt(
      'k',
      1,
      async () => {
        ran += 1
      },
      60,
    )
    expect(ok).toBe(true)
    expect(ran).toBe(1)
    const ok2 = await rl.attempt(
      'k',
      1,
      async () => {
        ran += 1
      },
      60,
    )
    expect(ok2).toBe(false)
    store.stopSweep()
  })
})

describe.each(storeFactories)('RateLimiter windows (%s store)', (_name, factory) => {
  let h: StoreHandle
  let rl: RateLimiter

  beforeEach(async () => {
    h = await factory()
    rl = new RateLimiter(h.store)
  })
  afterEach(async () => {
    await h.cleanup()
  })

  test('the window resets without a restart', async () => {
    for (let i = 0; i < 3; i += 1) await rl.hit('w', 1)
    expect(await rl.tooManyAttempts('w', 3)).toBe(true)
    await sleep(PAST_WINDOW_MS)
    expect(await rl.tooManyAttempts('w', 3)).toBe(false)
    expect(await rl.attempts('w')).toBe(0)
    expect(await rl.attempt('w', 3, () => undefined, 1)).toBe(true)
  })

  test('availableIn is the real remaining time and later hits do not push it back', async () => {
    await rl.hit('r', 60)
    const first = await rl.availableIn('r')
    expect(first).toBeGreaterThanOrEqual(59)
    expect(first).toBeLessThanOrEqual(60)
    await sleep(500)
    await rl.hit('r', 60)
    expect(await rl.availableIn('r')).toBeLessThanOrEqual(first)
  })

  test('availableIn is 0 without a timer and for a legacy timer value', async () => {
    expect(await rl.availableIn('never')).toBe(0)
    await h.store.put('rl:legacy:timer', 1, 60)
    expect(await rl.availableIn('legacy')).toBe(0)
  })

  test('concurrent first hits are all counted and the counter expires', async () => {
    await Promise.all(Array.from({ length: 20 }, async () => await rl.hit('c', 1)))
    expect(await rl.attempts('c')).toBe(20)
    if (h.pttl) expect(await h.pttl('rl:c')).toBeGreaterThan(0)
    await sleep(PAST_WINDOW_MS)
    expect(await rl.attempts('c')).toBe(0)
  })

  test('a counter left without expiry by an older version heals on its next hit', async () => {
    await h.store.put('rl:old', 9999)
    await rl.hit('old', 1)
    await sleep(PAST_WINDOW_MS)
    expect(await rl.attempts('old')).toBe(0)
  })

  test('a named limiter respects the window', async () => {
    const named = rl.for('api', () => ({ key: 'named', maxAttempts: 1, decaySeconds: 1 }))
    expect(await named.attempt({}, () => undefined)).toBe(true)
    expect(await named.attempt({}, () => undefined)).toBe(false)
    await sleep(PAST_WINDOW_MS)
    expect(await named.attempt({}, () => undefined)).toBe(true)
  })

  test('resetAttempts and clear remove the counter and the timer', async () => {
    await rl.hit('x', 60)
    await rl.resetAttempts('x')
    expect(await rl.attempts('x')).toBe(0)
    expect(await rl.availableIn('x')).toBe(0)
    await rl.hit('y', 60)
    await rl.clear('y')
    expect(await rl.attempts('y')).toBe(0)
    expect(await rl.availableIn('y')).toBe(0)
  })
})
