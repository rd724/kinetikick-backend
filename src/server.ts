import { createServer, type IncomingMessage } from 'node:http'
import { makeApi, tidy } from './api.ts'
import { openDb } from './db.ts'

const live = process.env.NODE_ENV === 'production'
const url = process.env.DATABASE_URL
if (live && !url) { console.error('DATABASE_URL is missing: paste the Neon connection string into the Render settings.'); process.exit(1) }

const db = await openDb(url, '.data')
const api = makeApi(db, { secure: live })
const clear = () => void tidy(db).catch(e => console.error('tidy', e.message))
clear()
setInterval(clear, 60 * 60 * 1000).unref()

/** Who is asking, for the limits on tries. Netlify passes the visitor's address on. */
function address(req: IncomingMessage): string {
  const via = req.headers['x-nf-client-connection-ip'] ?? req.headers['x-forwarded-for']
  return (Array.isArray(via) ? via[0] : via)?.split(',')[0].trim() || req.socket.remoteAddress || 'unknown'
}

const MOST = 1_000_000
const server = createServer(async (req, res) => {
  try {
    const parts: Buffer[] = []
    let size = 0
    for await (const p of req) {
      size += (p as Buffer).length
      if (size > MOST) { res.writeHead(413, { 'content-type': 'application/json', connection: 'close' }).end('{"error":"Too much at once"}'); return }
      parts.push(p as Buffer)
    }
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
    const plain = req.method === 'GET' || req.method === 'HEAD'
    const out = await api(new Request(`http://api${req.url?.startsWith('/') ? req.url : '/'}`, { method: req.method, headers, body: plain ? undefined : Buffer.concat(parts) }), address(req))
    res.writeHead(out.status, Object.fromEntries(out.headers)).end(Buffer.from(await out.arrayBuffer()))
  } catch (e) {
    console.error('request', e)
    if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json' })
    res.end('{"error":"That could not be read"}')
  }
})
server.requestTimeout = 30_000
const port = Number(process.env.PORT ?? 8787)
server.listen(port, () => console.log(`KinetiKick backend on ${port}, ${url ? 'Postgres' : 'local test database in .data'}`))

for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => server.close(() => void db.close().finally(() => process.exit(0))))
