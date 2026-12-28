// Nothing from a browser is kept as it came: every value is picked out by name and checked.

export class Refused extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}
const refuse = (message: string): never => { throw new Refused(400, message) }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | null => (all.includes(v as T) ? (v as T) : null)
const whole = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null)
const short = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v) ? v : null)

export const MODES = ['mma', 'taekwondo'] as const
export const KICKS = ['Rear roundhouse', 'Lead roundhouse', 'Switch kick', 'Body kick', 'Low kick', 'Front kick', 'Side kick', 'Back kick', 'Hook kick', 'Axe kick', 'Spinning hook kick', 'Jump back kick', 'Tornado kick'] as const

export function name(v: unknown): string {
  const n = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return /^[a-z0-9_]{3,20}$/.test(n) ? n : refuse('Usernames are 3 to 20 letters, numbers or _')
}
const COMMON = ['password', '12345678', '123456789', '1234567890', 'qwertyui', 'qwerty123', 'iloveyou', '11111111', 'kinetikick', 'taekwondo', 'password1', 'abcd1234']
export function newPassword(v: unknown, user: string): string {
  const p = typeof v === 'string' ? v : ''
  if (p.length < 8) refuse('Passwords need 8 characters or more')
  if (p.length > 128) refuse('That password is too long')
  const low = p.toLowerCase()
  if (COMMON.includes(low) || low.includes(user) || new Set(low).size < 4) refuse('That password is too easy to guess')
  return p
}
export const typedPassword = (v: unknown): string => (typeof v === 'string' && v.length <= 128 ? v : '')

export type Profile = { heightCm: number; age: number | null; stance: 'orthodox' | 'southpaw' }
export function profile(v: unknown): Profile {
  if (!isObject(v)) return refuse('Your details are missing')
  return {
    heightCm: whole(v.heightCm, 90, 230) ?? refuse('Height is between 90 and 230 cm'),
    age: v.age === null ? null : whole(v.age, 5, 100) ?? refuse('Check your age'),
    stance: oneOf(v.stance, ['orthodox', 'southpaw']) ?? 'orthodox',
  }
}
export function coach(v: unknown) {
  const c = isObject(v) ? v : {}
  return { mode: oneOf(c.mode, MODES) ?? 'mma', kickType: oneOf(c.kickType, KICKS) ?? 'Rear roundhouse', voice: c.voice !== false }
}

export const MOST_AT_ONCE = 200
export const kickId = (v: unknown): string | null => { const s = short(v, 80); return s && /^[\w.:-]+$/.test(s) ? s : null }

/** One kick: scores and mistakes only. There is no place here for a picture. */
export function kick(v: unknown) {
  if (!isObject(v)) return null
  const id = kickId(v.id), session = kickId(v.session), type = oneOf(v.type, KICKS), side = oneOf(v.side, ['left', 'right'])
  const at = whole(v.at, 1_600_000_000_000, Date.now() + 86_400_000)
  if (!id || !session || !type || !side || at === null || !isObject(v.score)) return null
  const mma = whole(v.score.mma, 0, 100), taekwondo = whole(v.score.taekwondo, 0, 100)
  if (mma === null || taekwondo === null) return null
  const listed = isObject(v.fix) ? v.fix : {}
  const fixes = (list: unknown) => (Array.isArray(list) ? list : []).slice(0, 25).flatMap(f => {
    if (!isObject(f)) return []
    const fid = kickId(f.id), cue = short(f.cue, 60), cost = whole(Number(f.cost) * 10, 0, 1000)
    return fid && cue && cost !== null ? [{ id: fid, cue, cost: cost / 10 }] : []
  })
  return {
    id, session, at, type, side, source: oneOf(v.source, ['live', 'video']) ?? 'live', seenAs: oneOf(v.seenAs, KICKS),
    score: { mma, taekwondo }, fix: { mma: fixes(listed.mma), taekwondo: fixes(listed.taekwondo) },
  }
}
