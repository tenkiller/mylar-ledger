import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDb } from './db.ts'
import { findOrCreateUser } from './users.ts'

const NOW = Date.parse('2026-06-01T00:00:00.000Z')

let db: DatabaseSync

beforeEach(() => {
  db = openDb(':memory:')
})

const userCount = (): number => (db.prepare('SELECT count(*) AS n FROM user').get() as { n: number }).n

describe('findOrCreateUser', () => {
  it('creates a user on first sign-in and returns the same id afterwards', () => {
    const first = findOrCreateUser(db, 'google', 'sub-1', NOW)
    const again = findOrCreateUser(db, 'google', 'sub-1', NOW + 1000)
    expect(again).toBe(first)
    expect(userCount()).toBe(1)
    expect(db.prepare('SELECT created_at FROM user WHERE id = ?').get(first)).toEqual({
      created_at: '2026-06-01T00:00:00.000Z',
    })
  })

  it('treats the same sub from different providers as different users', () => {
    const apple = findOrCreateUser(db, 'apple', 'shared-sub', NOW)
    const google = findOrCreateUser(db, 'google', 'shared-sub', NOW)
    expect(apple).not.toBe(google)
    expect(userCount()).toBe(2)
  })

  it('stores nothing beyond the provider identity', () => {
    const columns = (db.prepare('PRAGMA table_info(user)').all() as { name: string }[]).map(c => c.name)
    expect(columns.sort()).toEqual(['created_at', 'id', 'provider', 'sub'])
  })

  it('rejects an unknown provider at the schema', () => {
    const insert = db.prepare("INSERT INTO user (id, provider, sub, created_at) VALUES ('u1', 'github', 's', 'x')")
    expect(() => insert.run()).toThrow(/CHECK constraint/)
    expect(userCount()).toBe(0)
  })
})
