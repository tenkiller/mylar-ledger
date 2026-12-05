import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { toTimestamp, type Provider } from '@mylar/shared'

/** Returns the id of the user for this provider identity, creating the user on first sign-in. */
export function findOrCreateUser(db: DatabaseSync, provider: Provider, sub: string, now: number): string {
  // Targets only the (provider, sub) conflict; OR IGNORE would also swallow CHECK and NOT NULL failures.
  db.prepare(
    'INSERT INTO user (id, provider, sub, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (provider, sub) DO NOTHING',
  ).run(randomUUID(), provider, sub, toTimestamp(now))
  const row = db.prepare('SELECT id FROM user WHERE provider = ? AND sub = ?').get(provider, sub) as
    { id: string } | undefined
  if (!row) throw new Error('user row missing after insert')
  return row.id
}
