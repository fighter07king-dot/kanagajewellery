import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { config } from '../config';

/** Applies database/migrations/*.sql in order, each in its own transaction. */
export async function runMigrations(log: (m: string) => void = console.log): Promise<void> {
  const client = new Client({ connectionString: config.databaseUrl, options: `-c timezone=${config.timezone}` });
  await client.connect();
  try {
    // Connection poolers (Neon, Supabase, PgBouncer) may drop the "timezone" start-up option, which would put
    // attendance and day totals on UTC. Set it for this session, and save it on the database itself so every
    // future connection uses shop time no matter how it connects.
    await client.query(`SELECT set_config('timezone', $1, false)`, [config.timezone]);
    try {
      const q = await client.query(`SELECT format('ALTER DATABASE %I SET timezone = %L', current_database(), $1::text) AS sql`, [config.timezone]);
      await client.query(q.rows[0].sql);
    } catch (e) {
      log(`Note: could not save the time zone on the database (${(e as Error).message}). Each connection still sets it.`);
    }
    const hasTable = await client.query(`SELECT to_regclass('public.schema_migrations') AS t`);
    const applied = new Set<string>();
    if (hasTable.rows[0].t) {
      const r = await client.query('SELECT name FROM schema_migrations');
      r.rows.forEach((x) => applied.add(x.name));
    }
    const files = readdirSync(config.migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (applied.has(f)) continue;
      const sql = readFileSync(join(config.migrationsDir, f), 'utf8');
      log(`Applying migration ${f}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => { console.log('Database is up to date.'); process.exit(0); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
