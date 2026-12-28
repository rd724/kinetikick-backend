export type Row = Record<string, any>
export type Run = (sql: string, args?: unknown[]) => Promise<Row[]>
export type Db = {
  run: Run
  /** Everything inside happens, or nothing does. */
  together: <T>(work: (run: Run) => Promise<T>) => Promise<T>
  close: () => Promise<void>
}

const TABLES = `
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  password text not null,
  recovery text not null,
  guardian_ok boolean not null,
  profile jsonb not null,
  coach jsonb not null,
  created timestamptz not null default now()
);
create table if not exists sessions (
  token text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires timestamptz not null
);
create index if not exists sessions_user on sessions(user_id);
create table if not exists kicks (
  user_id uuid not null references users(id) on delete cascade,
  id text not null,
  at bigint not null,
  data jsonb not null,
  primary key (user_id, id)
);
create table if not exists gone (
  user_id uuid not null references users(id) on delete cascade,
  id text not null,
  primary key (user_id, id)
);
create table if not exists attempts (
  key text primary key,
  n int not null,
  until timestamptz not null
);`

/** Postgres when there is an address for it, otherwise a small Postgres inside this program for work on a laptop. */
export async function openDb(url: string | undefined, folder?: string): Promise<Db> {
  const db = url ? await server(url) : await local(folder)
  return db
}

async function server(url: string): Promise<Db> {
  const { default: pg } = await import('pg')
  const pool = new pg.Pool({ connectionString: url, max: 5 })
  // Neon closes idle connections; the pool opens a new one when it is needed.
  pool.on('error', e => console.error('database connection lost:', e.message))
  await pool.query(TABLES)
  return {
    run: async (sql, args) => (await pool.query(sql, args as any[])).rows,
    together: async work => {
      const c = await pool.connect()
      try {
        await c.query('begin')
        const out = await work(async (sql, args) => (await c.query(sql, args as any[])).rows)
        await c.query('commit')
        return out
      } catch (e) {
        await c.query('rollback').catch(() => undefined)
        throw e
      } finally {
        c.release()
      }
    },
    close: () => pool.end(),
  }
}

async function local(folder?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite')
  const db = new PGlite(folder)
  await db.exec(TABLES)
  return {
    run: async (sql, args) => (await db.query<Row>(sql, args as any[])).rows,
    together: work => db.transaction(tx => work(async (sql, args) => (await tx.query<Row>(sql, args as any[])).rows)) as Promise<any>,
    close: () => db.close(),
  }
}
