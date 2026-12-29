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
  withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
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
    const clientFromPool = (): DbClient => ({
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
      async withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
        const client = await pool.connect();
        const tx: DbClient = {
          driver: "postgres",
          async query<TRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<TRow>> {
            const res = await client.query(sql, params);
            return {
              rows: res.rows as TRow[],
              rowCount: res.rowCount ?? res.rows.length,
            };
          },
          async exec(sql: string): Promise<void> {
            await client.query(sql);
          },
          async withTransaction<TInner>(inner: (nested: DbClient) => Promise<TInner>): Promise<TInner> {
            return inner(tx);
          },
          async close(): Promise<void> {
            // The pool owns the connection lifetime.
          },
        };
        try {
          await client.query("begin");
          const result = await fn(tx);
          await client.query("commit");
          return result;
        } catch (err) {
          try {
            await client.query("rollback");
          } catch {
            // Keep the original error.
          }
          throw err;
        } finally {
          client.release();
        }
      },
      async close(): Promise<void> {
        await pool.end();
      },
    });
    return clientFromPool();
  }

  const dataDir = options.pgliteDataDir?.trim();
  const pglite = dataDir && dataDir !== "memory://" ? new PGlite(dataDir) : new PGlite();
  await pglite.waitReady;

  const pgliteClient: DbClient = {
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
    async withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      await pglite.query("begin");
      try {
        const result = await fn(pgliteClient);
        await pglite.query("commit");
        return result;
      } catch (err) {
        try {
          await pglite.query("rollback");
        } catch {
          // Keep the original error.
        }
        throw err;
      }
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };
  return pgliteClient;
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
