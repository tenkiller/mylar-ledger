import type { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { pullQuerySchema, pushRequestSchema, toTimestamp } from '@mylar/shared'
import { createAuth, SINGLE_USER_ID, type AppEnv } from './auth.ts'
import { socketClientIp, type ClientIpResolver } from './clientip.ts'
import { applyMutations, pullChanges } from './sync.ts'

export const DEFAULT_ALLOWED_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]']
/** A device clock further ahead than this would freeze rows under last-write-wins. */
export const MAX_CLOCK_AHEAD_MS = 5 * 60_000
export const MAX_PUSH_BYTES = 4 * 1024 * 1024
export { SINGLE_USER_ID }

/**
 * Required, with no default, so every caller must choose: there is no path to an unauthenticated
 * server by omission. `disabled` is for loopback development and tests only.
 */
export type AuthOptions = { passwordHash: string } | { disabled: true }

export interface AppOptions {
  auth: AuthOptions
  /** Hostnames (no port) the server answers to; anything else is rejected (DNS rebinding). */
  allowedHosts?: readonly string[]
  now?: () => number
  /** Resolves the client address used for login rate limiting. */
  clientIp?: ClientIpResolver
}

export function createApp(db: DatabaseSync, options: AppOptions): Hono<AppEnv> {
  const hosts = new Set(options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS)
  const now = options.now ?? Date.now
  const app = new Hono<AppEnv>()
  const auth =
    'passwordHash' in options.auth
      ? createAuth({
          db,
          passwordHash: options.auth.passwordHash,
          now,
          clientIp: options.clientIp ?? socketClientIp,
        })
      : undefined

  app.use('*', async (c, next) => {
    const url = new URL(c.req.url)
    if (!hosts.has(url.hostname)) return c.json({ error: 'forbidden_host' }, 403)
    const origin = c.req.header('origin')
    if (origin !== undefined && originHost(origin) !== url.host) {
      return c.json({ error: 'forbidden_origin' }, 403)
    }
    // Browsers label cross-site requests; refuse unsafe methods that are not same-origin.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const site = c.req.header('sec-fetch-site')
      if (site !== undefined && site !== 'same-origin' && site !== 'none') {
        return c.json({ error: 'forbidden_site' }, 403)
      }
    }
    await next()
  })

  // Every /sync/* handler reads userId from the context, so a middleware must set it on both paths.
  if (auth) {
    app.route('/auth', auth.routes)
    app.use('/sync/*', auth.requireAuth)
  } else {
    app.use('/sync/*', async (c, next) => {
      c.set('userId', SINGLE_USER_ID)
      await next()
    })
  }

  app.get('/healthz', c => {
    db.prepare('SELECT 1').get()
    return c.json({ ok: true })
  })

  app.use(
    '/sync/push',
    bodyLimit({
      maxSize: MAX_PUSH_BYTES,
      onError: c => c.json({ error: 'payload_too_large' }, 413),
    }),
  )

  app.post('/sync/push', async c => {
    // Requiring JSON forces a CORS preflight for cross-site callers, which we never approve.
    if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'unsupported_media_type' }, 415)
    }
    const body: unknown = await c.req.json().catch(() => null)
    const parsed = pushRequestSchema.safeParse(body)
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400)
    const latest = toTimestamp(now() + MAX_CLOCK_AHEAD_MS)
    if (parsed.data.mutations.some(m => m.record.updatedAt > latest)) {
      return c.json({ error: 'timestamp_in_future' }, 400)
    }
    return c.json(applyMutations(db, c.get('userId'), parsed.data.mutations))
  })

  app.get('/sync/pull', c => {
    const parsed = pullQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400)
    return c.json(pullChanges(db, c.get('userId'), parsed.data.since, parsed.data.limit))
  })

  return app
}

function originHost(origin: string): string | undefined {
  try {
    return new URL(origin).host
  } catch {
    return undefined
  }
}
