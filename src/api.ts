import * as clean from './clean.ts'
import { Refused } from './clean.ts'
import type { Db, Row, Run } from './db.ts'
import { digest, lock, newCode, newToken, nobody, opens, plainCode } from './secrets.ts'

const DAYS = 30
const MOST_KICKS = 5000
const MOST_BYTES = 1_000_000
/** Younger people can use the app without an account. */
export const YOUNGEST = 13
const GROWN = 18

type Options = { secure: boolean }
type Asked = { req: Request; ip: string; db: Db; body: Row; user: Row | null; token: string | null; options: Options }

const json = (body: unknown, status = 200, cookie?: string) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(cookie ? { 'set-cookie': cookie } : {}) },
})
const cookie = (token: string, seconds: number, { secure }: Options) => `kk=${token}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`

/** Counts tries and refuses once there have been too many. Counted before the check, so tries made at the same moment all count. */
async function count(db: Db, key: string, most: number, minutes: number) {
  const [row] = await db.run(`
    insert into attempts (key, n, until) values ($1, 1, now() + $2 * interval '1 minute')
    on conflict (key) do update set
      n = case when attempts.until < now() then 1 else attempts.n + 1 end,
      until = case when attempts.until < now() then excluded.until else attempts.until end
    returning n`, [digest(key), minutes])
  if (row.n > most) throw new Refused(429, `Too many tries. Wait ${minutes} minutes`)
}
const forget = (db: Db, key: string) => db.run('delete from attempts where key = $1', [digest(key)])

async function signIn(run: Run, id: string): Promise<string> {
  const token = newToken()
  await run(`insert into sessions (token, user_id, expires) values ($1, $2, now() + $3 * interval '1 day')`, [digest(token), id, DAYS])
  return token
}

async function everything(db: Db, user: Row) {
  const [kicks, gone] = await Promise.all([
    db.run('select data from kicks where user_id = $1 order by at', [user.id]),
    db.run('select id from gone where user_id = $1', [user.id]),
  ])
  return { user: { id: user.id, name: user.name }, profile: user.profile, coach: user.coach, kicks: kicks.map(k => k.data), gone: gone.map(g => g.id) }
}
const mustBeIn = (a: Asked): Row => { if (!a.user) throw new Refused(401, 'Sign in first'); return a.user }

async function join(a: Asked) {
  const { db, body } = a
  const name = clean.name(body.name), password = clean.newPassword(body.password, name), profile = clean.profile(body.profile)
  if (profile.age === null) throw new Refused(400, 'Add your age')
  if (profile.age < YOUNGEST) throw new Refused(403, `You need to be ${YOUNGEST} to have an account. KinetiKick works without one`)
  if (profile.age < GROWN && body.guardian !== true) throw new Refused(400, 'Ask a parent or guardian first')
  await count(db, `join ${a.ip}`, 20, 60)
  const code = newCode(), locked = await lock(password)
  const made = await db.together(async run => {
    const [user] = await run(`
      insert into users (name, password, recovery, guardian_ok, profile, coach) values ($1, $2, $3, $4, $5, $6)
      on conflict (name) do nothing returning *`,
      [name, locked, digest(plainCode(code)), body.guardian === true, JSON.stringify(profile), JSON.stringify(clean.coach(body.coach))])
    return user && { user, token: await signIn(run, user.id) }
  })
  if (!made) throw new Refused(409, 'That username is taken')
  return json({ ...(await everything(db, made.user)), code }, 201, cookie(made.token, DAYS * 86400, a.options))
}

async function login(a: Asked) {
  const { db, body } = a
  const typed = typeof body.name === 'string' ? body.name.trim().toLowerCase().slice(0, 40) : ''
  await count(db, `ip ${a.ip}`, 60, 15)
  await count(db, `user ${typed}`, 10, 15)
  const [user] = await db.run('select * from users where name = $1', [typed])
  const right = await opens(clean.typedPassword(body.password), user?.password ?? (await nobody))
  if (!user || !right) throw new Refused(401, 'Wrong username or password')
  await forget(db, `user ${typed}`)
  const token = await signIn(db.run, user.id)
  return json(await everything(db, user), 200, cookie(token, DAYS * 86400, a.options))
}

async function recover(a: Asked) {
  const { db, body } = a
  const typed = typeof body.name === 'string' ? body.name.trim().toLowerCase().slice(0, 40) : ''
  await count(db, `ip ${a.ip}`, 60, 15)
  await count(db, `code ${typed}`, 10, 15)
  const password = clean.newPassword(body.password, typed || ' ')
  const given = digest(plainCode(typeof body.code === 'string' ? body.code.slice(0, 60) : ''))
  const code = newCode(), locked = await lock(password)
  const made = await db.together(async run => {
    // The old code stops working in the same step, so it opens the account once.
    const [user] = await run('update users set password = $3, recovery = $4 where name = $1 and recovery = $2 returning *', [typed, given, locked, digest(plainCode(code))])
    if (!user) return null
    await run('delete from sessions where user_id = $1', [user.id])
    return { user, token: await signIn(run, user.id) }
  })
  if (!made) throw new Refused(401, 'That username and code do not match')
  await Promise.all([forget(db, `user ${typed}`), forget(db, `code ${typed}`)])
  return json({ ...(await everything(db, made.user)), code }, 200, cookie(made.token, DAYS * 86400, a.options))
}

async function logout(a: Asked) {
  if (a.token) await a.db.run('delete from sessions where token = $1', [digest(a.token)])
  return json({ user: null }, 200, cookie('', 0, a.options))
}

async function sync(a: Asked) {
  const user = mustBeIn(a), { body, db } = a
  const list = (v: unknown) => { const l = Array.isArray(v) ? v : []; if (l.length > clean.MOST_AT_ONCE) throw new Refused(413, 'Too much at once'); return l }
  const kicks = [...new Map(list(body.kicks).flatMap(k => { const c = clean.kick(k); return c ? [[c.id, c] as const] : [] })).values()]
  const gone = [...new Set(list(body.gone).flatMap(id => clean.kickId(id) ?? []))]
  const profile = body.profile === undefined ? null : clean.profile(body.profile)
  const coach = body.coach === undefined ? null : clean.coach(body.coach)
  await db.together(async run => {
    // One sync at a time for each account.
    await run('select id from users where id = $1 for update', [user.id])
    if (profile) await run('update users set profile = $2 where id = $1', [user.id, JSON.stringify(profile)])
    if (coach) await run('update users set coach = $2 where id = $1', [user.id, JSON.stringify(coach)])
    if (gone.length) {
      await run('insert into gone (user_id, id) select $1, unnest($2::text[]) on conflict do nothing', [user.id, gone])
      await run('delete from kicks where user_id = $1 and id = any($2::text[])', [user.id, gone])
    }
    // A kick deleted on one device must not come back from another that still has it.
    if (kicks.length) await run(`
      insert into kicks (user_id, id, at, data)
      select $1, k->>'id', (k->>'at')::bigint, k from jsonb_array_elements($2::jsonb) k
      where not exists (select 1 from gone g where g.user_id = $1 and g.id = k->>'id')
      on conflict (user_id, id) do update set at = excluded.at, data = excluded.data`, [user.id, JSON.stringify(kicks)])
    await run('delete from kicks where user_id = $1 and id in (select id from kicks where user_id = $1 order by at desc offset $2)', [user.id, MOST_KICKS])
  })
  return json({ saved: kicks.map(k => k.id) })
}

async function remove(a: Asked) {
  const user = mustBeIn(a)
  await count(a.db, `user ${user.name}`, 10, 15)
  if (!(await opens(clean.typedPassword(a.body.password), user.password))) throw new Refused(401, 'Wrong password')
  await a.db.run('delete from users where id = $1', [user.id])
  await forget(a.db, `user ${user.name}`)
  return json({ user: null }, 200, cookie('', 0, a.options))
}

const ROUTES: Record<string, (a: Asked) => Promise<Response>> = {
  'GET /api/me': async a => json(a.user ? await everything(a.db, a.user) : { user: null }),
  'POST /api/join': join,
  'POST /api/login': login,
  'POST /api/recover': recover,
  'POST /api/logout': logout,
  'POST /api/sync': sync,
  'POST /api/delete': remove,
}

async function readBody(req: Request): Promise<Row> {
  const text = await req.text()
  if (Buffer.byteLength(text) > MOST_BYTES) throw new Refused(413, 'Too much at once')
  try {
    const body = JSON.parse(text)
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body
  } catch { /* said below */ }
  throw new Refused(400, 'That could not be read')
}

export function makeApi(db: Db, options: Options) {
  return async (req: Request, ip: string): Promise<Response> => {
    const route = `${req.method} ${new URL(req.url).pathname}`
    if (route === 'GET /api/health') return json({ ok: true })
    const work = ROUTES[route]
    try {
      if (!work) throw new Refused(404, 'Not found')
      let body: Row = {}
      if (req.method !== 'GET') {
        // Another website can not send this header without asking first, and it is never given leave.
        if (req.headers.get('x-kinetikick') !== '1') throw new Refused(403, 'Not allowed')
        body = await readBody(req)
      }
      const token = /(?:^|;\s*)kk=([\w-]{43})(?:;|$)/.exec(req.headers.get('cookie') ?? '')?.[1] ?? null
      const [user] = token ? await db.run('select u.* from sessions s join users u on u.id = s.user_id where s.token = $1 and s.expires > now()', [digest(token)]) : []
      return await work({ req, ip, db, body, user: user ?? null, token, options })
    } catch (e) {
      if (e instanceof Refused) return json({ error: e.message }, e.status)
      // The details are for the log, not for whoever asked.
      console.error(route, e)
      return json({ error: 'Something went wrong. Try again' }, 500)
    }
  }
}

/** Throws out what has run its time. */
export async function tidy(db: Db) {
  await db.run('delete from sessions where expires < now()')
  await db.run('delete from attempts where until < now()')
}
