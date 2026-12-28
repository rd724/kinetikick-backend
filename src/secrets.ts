import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'

const COST: ScryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const stretch = (password: string, salt: Buffer) => new Promise<Buffer>((ok, no) =>
  scrypt(password.normalize('NFKC'), salt, 32, COST, (e, key) => (e ? no(e) : ok(key))))

export async function lock(password: string): Promise<string> {
  const salt = randomBytes(16)
  return `${salt.toString('base64')}.${(await stretch(password, salt)).toString('base64')}`
}
export async function opens(password: string, kept: string): Promise<boolean> {
  const [salt, key] = kept.split('.').map(s => Buffer.from(s, 'base64'))
  return timingSafeEqual(await stretch(password, salt), key)
}
/** Checked against when there is no such user, so the answer takes just as long. */
export const nobody = lock(randomBytes(16).toString('hex'))

/** For secrets that are long and random already: one quick hash is enough. */
export const digest = (secret: string) => createHash('sha256').update(secret).digest('hex')
export const newToken = () => randomBytes(32).toString('base64url')

// No 0/O or 1/I/L: people copy these by hand.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export function newCode(): string {
  let code = ''
  while (code.length < 16) for (const b of randomBytes(24)) if (b < 248 && code.length < 16) code += LETTERS[b % 31]
  return code.match(/.{4}/g)!.join('-')
}
export const plainCode = (typed: string) => typed.toUpperCase().replace(/[^A-Z0-9]/g, '')
