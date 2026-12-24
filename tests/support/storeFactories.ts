import crypto from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { CacheStore } from '../../src/contracts/CacheStore.js'
import { FileStore } from '../../src/drivers/FileStore.js'
import { MemoryStore } from '../../src/drivers/MemoryStore.js'
import { RedisStore } from '../../src/drivers/RedisStore.js'

/** Port of a throwaway Redis; the Redis cases are skipped when it is unset. */
export const REDIS_PORT = process.env.ATLEX_TEST_REDIS_PORT

export interface StoreHandle {
  store: CacheStore
  cleanup(): Promise<void>
  /** Remaining time to live in ms as Redis reports it (-1 = no expiry). Redis only. */
  pttl?(key: string): Promise<number>
}

export type StoreFactory = () => Promise<StoreHandle>

const memory: StoreFactory = async () => {
  const store = new MemoryStore({ sweepInterval: 60_000 })
  return {
    store,
    cleanup: async () => {
      store.stopSweep()
    },
  }
}

const file: StoreFactory = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atlex-cache-ttl-'))
  return {
    store: new FileStore({ storagePath: dir, prefix: 'p' }),
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

const redis: StoreFactory = async () => {
  const prefix = `atlex-test-${crypto.randomUUID()}`
  const store = new RedisStore({ host: '127.0.0.1', port: Number(REDIS_PORT), prefix })
  const client = store.getRedisClient()
  return {
    store,
    pttl: async (key) => await client.pttl(`${prefix}:${key}`),
    cleanup: async () => {
      const keys = await client.keys(`${prefix}:*`)
      if (keys.length > 0) await client.del(...keys)
      await store.disconnect()
    },
  }
}

/** Every real store, Redis only when {@link REDIS_PORT} is set. */
export const storeFactories: [string, StoreFactory][] = [
  ['memory', memory],
  ['file', file],
  ...(REDIS_PORT === undefined ? [] : [['redis', redis] as [string, StoreFactory]]),
]

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

/** Slightly longer than a 1 s window. */
export const PAST_WINDOW_MS = 1100
