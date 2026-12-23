import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  readonly driver: "postgres" | "pglite";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export interface DbMigration {
  id: string;
  sql: string;
}

export interface CreateDbOptions {
  databaseUrl?: string;
  pgliteDataDir?: string;
}

export async function createDbClient(options: CreateDbOptions = {}): Promise<DbClient> {
  const databaseUrl = options.databaseUrl?.trim();
  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    return {
      driver: "postgres",
      async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
        const res = await pool.query(sql, params);
        return {
          rows: res.rows as T[],
          rowCount: res.rowCount ?? res.rows.length,
        };
      },
      async exec(sql: string): Promise<void> {
        await pool.query(sql);
      },
      async close(): Promise<void> {
        await pool.end();
      },
    };
  }

  const dataDir = options.pgliteDataDir?.trim();
  const pglite = dataDir && dataDir !== "memory://" ? new PGlite(dataDir) : new PGlite();
  await pglite.waitReady;

  return {
    driver: "pglite",
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const res = await pglite.query<T>(sql, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
    async exec(sql: string): Promise<void> {
      await pglite.exec(sql);
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };
}

export async function runMigrations(db: DbClient, migrations: DbMigration[]): Promise<string[]> {
  await db.exec(`
    create table if not exists open_mcp_migrations (
      id text primary key,
      applied_at timestamptz not null default now()
    );
  `);

  const appliedRows = await db.query<{ id: string }>("select id from open_mcp_migrations");
  const applied = new Set(appliedRows.rows.map((r) => r.id));
  const newlyApplied: string[] = [];

  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    await db.exec(migration.sql);
    await db.query("insert into open_mcp_migrations (id) values ($1) on conflict (id) do nothing", [migration.id]);
    newlyApplied.push(migration.id);
  }

  return newlyApplied;
}
