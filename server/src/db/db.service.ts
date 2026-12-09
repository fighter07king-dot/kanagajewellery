import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, types } from 'pg';
import { config } from '../config';

// numeric -> number (values are already rounded by PostgreSQL), bigint -> number, date -> 'YYYY-MM-DD'
types.setTypeParser(1700, (v: string) => parseFloat(v));
types.setTypeParser(20, (v: string) => parseInt(v, 10));
types.setTypeParser(1082, (v: string) => v);

@Injectable()
export class DbService implements OnModuleDestroy {
  readonly pool = new Pool({
    connectionString: config.databaseUrl,
    max: 10,
    options: `-c timezone=${config.timezone}`,
  });

  constructor() {
    // Belt and braces: some poolers ignore the start-up option, so set shop time on every new connection too.
    this.pool.on('connect', (c) => { c.query(`SELECT set_config('timezone', $1, false)`, [config.timezone]).catch(() => undefined); });
  }

  async query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    const r = await this.pool.query(sql, params as any[]);
    return r.rows as T[];
  }

  async one<T = any>(sql: string, params: unknown[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
