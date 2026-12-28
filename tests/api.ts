// `npm test`: the whole API against a real Postgres that lives only while this runs.
import { makeApi, tidy } from '../src/api.ts'
import { openDb } from '../src/db.ts'

const db = await openDb(undefined)
const api = makeApi(db, { secure: true })
let checks = 0, failed = 0
const check = (what: string, ok: boolean, more?: unknown) => { checks++; if (!ok) { failed++; console.log('FAILED', what, more === undefined ? '' : JSON.stringify(more)) } }

/** One browser with its own cookie. */
function browser(ip = '1.1.1.1') {
  const b = {
    cookie: '', set: '',
    async ask(method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-kinetikick': '1' }) {
      const res = await api(new Request(`http://api/api/${path}`, { method, headers: { ...headers, ...(b.cookie ? { cookie: b.cookie } : {}) }, body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body ?? {}) }), ip)
      const set = res.headers.get('set-cookie')
      if (set) { b.set = set; b.cookie = set.split(';')[0] }
      return { status: res.status, body: await res.json() as any }
    },
  }
  return b
}
const PASSWORD = 'heavy-bag-77'
const adult = (name: string, more = {}) => ({ name, password: PASSWORD, profile: { heightCm: 172, age: 25, stance: 'orthodox' }, coach: { mode: 'taekwondo', kickType: 'Side kick', voice: false }, ...more })
const kick = (id: string, more = {}) => ({ id, session: 's1', at: 1_766_900_000_000, type: 'Rear roundhouse', side: 'right', source: 'live', seenAs: null, score: { mma: 71, taekwondo: 64 }, fix: { mma: [{ id: 'lean-high', cue: 'Less lean', cost: 7.84 }], taekwondo: [] }, ...more })

// ---- Signing up
const a = browser()
const joined = await a.ask('POST', 'join', adult('  Bag_Kicker '))
check('sign up works', joined.status === 201 && joined.body.user.name === 'bag_kicker', joined)
check('a recovery code is given', /^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$/.test(joined.body.code))
check('cookie is out of reach of scripts and other sites', /HttpOnly/.test(a.set) && /Secure/.test(a.set) && /SameSite=Lax/.test(a.set))
check('no secret comes back', !/password|recovery|token/i.test(JSON.stringify(joined.body)))
const me = await a.ask('GET', 'me')
check('details are kept', me.body.profile.heightCm === 172 && me.body.coach.mode === 'taekwondo' && me.body.coach.voice === false, me.body)
check('same name in capitals is taken', (await browser().ask('POST', 'join', adult('BAG_KICKER'))).status === 409)
const twins = await Promise.all([1, 2, 3].map(() => browser('2.2.2.2').ask('POST', 'join', adult('twin'))))
check('two at the same moment: one gets the name', twins.filter(t => t.status === 201).length === 1 && twins.filter(t => t.status === 409).length === 2)

const young = (age: number | null, guardian?: boolean) => browser('3.3.3.3').ask('POST', 'join', { ...adult(`kid${age}`), profile: { heightCm: 150, age, stance: 'orthodox' }, guardian })
check('12 is too young', (await young(12, true)).status === 403)
check('15 needs a parent', (await young(15)).status === 400)
check('15 with a parent', (await young(15, true)).status === 201)
check('age must be given', (await young(null)).status === 400)
for (const [why, name, password] of [['short name', 'ab', PASSWORD], ['spaces', 'a b c', PASSWORD], ['markup', '<b>hi</b>', PASSWORD], ['short password', 'fine_name', 'short1'], ['common password', 'fine_name', 'Password'], ['name inside password', 'fine_name', 'fine_name99'], ['one letter over and over', 'fine_name', 'aaaaaaaaaa']])
  check(`refused: ${why}`, (await browser('4.4.4.4').ask('POST', 'join', adult(name, { password }))).status === 400)

const [row] = await db.run(`select * from users where name = 'bag_kicker'`)
check('password and code are not stored as typed', !JSON.stringify(row).includes(PASSWORD) && !JSON.stringify(row).includes(joined.body.code))
const [ses] = await db.run('select token from sessions where user_id = $1', [row.id])
check('session is stored as a hash', !a.cookie.includes(ses.token))

// ---- Signing in
const b = browser()
check('wrong password', (await b.ask('POST', 'login', { name: 'bag_kicker', password: 'nope-nope-1' })).status === 401)
const ghost = await b.ask('POST', 'login', { name: 'not_there', password: PASSWORD })
check('an unknown name gets the same answer', ghost.status === 401 && ghost.body.error === 'Wrong username or password')
check('right password on a second device', (await b.ask('POST', 'login', { name: 'Bag_Kicker', password: PASSWORD })).status === 200)
for (const bad of [{ name: { a: 1 }, password: ['x'] }, { name: "' or 1=1 --", password: "' or 1=1 --" }, {}]) check('odd input is only a wrong login', (await browser().ask('POST', 'login', bad)).status === 401)

// ---- Saving
const sent = await a.ask('POST', 'sync', { kicks: [kick('k1'), kick('k2', { at: 1_766_900_001_000 }), kick('k2', { at: 1_766_900_001_000 })], profile: { heightCm: 180, age: 26, stance: 'southpaw' } })
check('kicks are saved', sent.status === 200 && sent.body.saved.length === 2, sent)
let seen = await b.ask('GET', 'me')
check('the other device sees them', seen.body.kicks.length === 2 && seen.body.kicks[0].id === 'k1' && seen.body.profile.stance === 'southpaw', seen.body)
check('mistakes come back whole', seen.body.kicks[0].fix.mma[0].cue === 'Less lean' && seen.body.kicks[0].fix.mma[0].cost === 7.8)
await b.ask('POST', 'sync', { gone: ['k1'] })
await a.ask('POST', 'sync', { kicks: [kick('k1')] })
seen = await a.ask('GET', 'me')
check('a deleted kick stays deleted', seen.body.kicks.length === 1 && seen.body.gone.includes('k1'), seen.body)
await a.ask('POST', 'sync', { kicks: [kick('k2', { type: 'Side kick', score: { mma: 90, taekwondo: 88 } })] })
seen = await a.ask('GET', 'me')
check('a kick judged again is replaced', seen.body.kicks.length === 1 && seen.body.kicks[0].type === 'Side kick')
await a.ask('POST', 'sync', { kicks: [kick('p1', { frames: ['data:image/jpeg;base64,AAAA'], picture: 'x', evil: '<script>' }), kick('p2', { type: 'Punch' }), kick('p3', { score: { mma: 1e9, taekwondo: 1 } }), kick('../x'), null, 7] })
seen = await a.ask('GET', 'me')
check('pictures and unknown fields are thrown away', !/frames|picture|script|base64/.test(JSON.stringify(seen.body)))
check('broken kicks are not saved', seen.body.kicks.map((k: any) => k.id).sort().join() === 'k2,p1', seen.body.kicks)
check('too many at once', (await a.ask('POST', 'sync', { kicks: Array.from({ length: 201 }, (_, i) => kick(`m${i}`)) })).status === 413)

// ---- Keeping people apart
const c = browser('5.5.5.5')
await c.ask('POST', 'join', adult('other_one'))
await c.ask('POST', 'sync', { kicks: [kick('k2', { score: { mma: 1, taekwondo: 1 } })], gone: ['p1'] })
seen = await a.ask('GET', 'me')
check('one account can not touch another', seen.body.kicks.length === 2 && seen.body.kicks.every((k: any) => k.score.mma > 1), seen.body.kicks)
check('nothing without signing in', (await browser().ask('POST', 'sync', { kicks: [kick('z')] })).status === 401)
const liar = browser(); liar.cookie = `kk=${'A'.repeat(43)}`
check('a made-up cookie is nobody', (await liar.ask('GET', 'me')).body.user === null)
check('another website can not act for you', (await a.ask('POST', 'logout', {}, { 'content-type': 'text/plain' })).status === 403)
check('unreadable body', (await a.ask('POST', 'sync', '{nope')).status === 400)
check('a body that is too big', (await a.ask('POST', 'sync', JSON.stringify({ x: 'y'.repeat(1_100_000) }))).status === 413)
check('unknown page', (await a.ask('GET', 'users')).status === 404)

// ---- Forgotten password
const r = browser('6.6.6.6')
check('wrong code', (await r.ask('POST', 'recover', { name: 'bag_kicker', code: 'AAAA-AAAA-AAAA-AAAA', password: 'new-gloves-88' })).status === 401)
const back = await r.ask('POST', 'recover', { name: 'bag_kicker', code: joined.body.code.toLowerCase().replace(/-/g, ' '), password: 'new-gloves-88' })
check('right code sets a new password and gives a new code', back.status === 200 && back.body.code !== joined.body.code && back.body.kicks.length === 2, back)
check('every other device is signed out', (await a.ask('GET', 'me')).body.user === null && (await b.ask('GET', 'me')).body.user === null)
check('a code works once', (await browser('6.6.6.6').ask('POST', 'recover', { name: 'bag_kicker', code: joined.body.code, password: 'third-time-99' })).status === 401)
check('old password is dead', (await browser().ask('POST', 'login', { name: 'bag_kicker', password: PASSWORD })).status === 401)

// ---- Guessing
const guesses = await Promise.all(Array.from({ length: 14 }, (_, i) => browser(`7.7.7.${i}`).ask('POST', 'login', { name: 'other_one', password: `guess-${i}-guess` })))
check('guessing stops after ten, even all at once from many places', guesses.filter(g => g.status === 429).length === 4, guesses.map(g => g.status))
check('then even the right password waits', (await browser().ask('POST', 'login', { name: 'other_one', password: PASSWORD })).status === 429)
check('whoever is signed in stays so', (await c.ask('GET', 'me')).body.user?.name === 'other_one')
await db.run(`update attempts set until = now() - interval '1 second'`)
check('after the wait it works', (await browser().ask('POST', 'login', { name: 'other_one', password: PASSWORD })).status === 200)

// ---- Leaving
check('sign out', (await c.ask('POST', 'logout')).status === 200 && (await c.ask('GET', 'me')).body.user === null)
check('delete needs the password', (await r.ask('POST', 'delete', { password: 'wrong-wrong' })).status === 401)
check('delete', (await r.ask('POST', 'delete', { password: 'new-gloves-88' })).status === 200)
const left = await Promise.all(['sessions', 'kicks', 'gone'].map(t => db.run(`select count(*)::int as n from ${t} where user_id = $1`, [row.id])))
check('nothing of the account is left', left.every(l => l[0].n === 0) && (await db.run(`select 1 from users where name = 'bag_kicker'`)).length === 0, left)
await db.run(`update sessions set expires = now() - interval '1 day'`)
await tidy(db)
check('old sessions are cleared', (await db.run('select 1 from sessions')).length === 0)

console.log(`Backend: ${checks - failed}/${checks} checks passed`)
await db.close()
process.exit(failed ? 1 : 0)
