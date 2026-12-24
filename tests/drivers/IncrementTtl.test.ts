import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { MemoryStore } from '../../src/drivers/MemoryStore.js'
import { NullStore } from '../../src/drivers/NullStore.js'
import { Repository } from '../../src/Repository.js'
import { TaggedCache } from '../../src/TaggedCache.js'
import { TagSet } from '../../src/TagSet.js'
import {
  PAST_WINDOW_MS,
  sleep,
  type StoreHandle,
  storeFactories,
} from '../support/storeFactories.js'

describe.each(storeFactories)('increment with ttl (%s store)', (_name, factory) => {
  let h: StoreHandle

  beforeEach(async () => {
    h = await factory()
  })
  afterEach(async () => {
    await h.cleanup()
  })

  test('a new key gets the ttl in the same step', async () => {
    expect(await h.store.increment('k', 1, 1)).toBe(1)
    if (h.pttl) expect(await h.pttl('k')).toBeGreaterThan(0)
    await sleep(PAST_WINDOW_MS)
    expect(await h.store.get('k')).toBeNull()
  })

  test('increment without ttl keeps an existing expiry', async () => {
    await h.store.put('k', 5, 1)
    expect(await h.store.increment('k')).toBe(6)
    await sleep(PAST_WINDOW_MS)
    expect(await h.store.get('k')).toBeNull()
  })

  test('an existing expiry is not extended', async () => {
    await h.store.put('k', 0, 1)
    expect(await h.store.increment('k', 1, 60)).toBe(1)
    await sleep(PAST_WINDOW_MS)
    expect(await h.store.get('k')).toBeNull()
  })

  test('a key without expiry gets one when ttl is given', async () => {
    await h.store.put('k', 5)
    expect(await h.store.increment('k', 1, 1)).toBe(6)
    await sleep(PAST_WINDOW_MS)
    expect(await h.store.get('k')).toBeNull()
  })

  test('increment without ttl on a key without expiry leaves it without expiry', async () => {
    await h.store.put('k', 1)
    expect(await h.store.increment('k')).toBe(2)
    if (h.pttl) expect(await h.pttl('k')).toBe(-1)
    expect(await h.store.get('k')).toBe(2)
  })

  test('decrement keeps an existing expiry', async () => {
    await h.store.put('k', 3, 1)
    expect(await h.store.decrement('k')).toBe(2)
    await sleep(PAST_WINDOW_MS)
    expect(await h.store.get('k')).toBeNull()
  })

  test('concurrent increments are all counted and the key expires', async () => {
    await Promise.all(Array.from({ length: 50 }, async () => await h.store.increment('k', 1, 1)))
    expect(await h.store.get('k')).toBe(50)
    if (h.pttl) expect(await h.pttl('k')).toBeGreaterThan(0)
    await sleep(PAST_WINDOW_MS)
    expect(await h.store.get('k')).toBeNull()
  })
})

describe('increment ttl pass-through', () => {
  test('Repository forwards ttl to the store', async () => {
    const store = new MemoryStore({ sweepInterval: 60_000 })
    const spy = vi.spyOn(store, 'increment')
    await new Repository(store, { prefix: 'app' }).increment('k', 2, 30)
    expect(spy).toHaveBeenCalledWith('app:k', 2, 30)
    store.stopSweep()
  })

  test('TaggedCache forwards ttl to the store', async () => {
    const store = new MemoryStore({ sweepInterval: 60_000 })
    const spy = vi.spyOn(store, 'increment')
    await new TaggedCache(store, new TagSet(store, ['t'])).increment('k', 1, 30)
    expect(spy).toHaveBeenCalledWith(expect.any(String), 1, 30)
    store.stopSweep()
  })

  test('NullStore accepts ttl and still returns 0', async () => {
    expect(await new NullStore().increment('k', 1, 60)).toBe(0)
  })
})
