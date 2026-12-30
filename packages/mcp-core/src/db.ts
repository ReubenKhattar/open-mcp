import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { PGlite, type Transaction } from "@electric-sql/pglite";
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
  down?: string;
}

export interface CreateDbOptions {
  databaseUrl?: string;
  pgliteDataDir?: string;
}

const txStorage = new AsyncLocalStorage<DbClient>();

function clearUninitializedPgliteLock(dataDir: string): void {
  // PGlite treats a non-empty directory that is not a database as fatal.
  // A leftover server.lock from a crashed first start must not block open.
  if (existsSync(join(dataDir, "PG_VERSION"))) return;
  const lockPath = join(dataDir, "server.lock");
  if (existsSync(lockPath)) unlinkSync(lockPath);
}

function wrapTransactionClient(
  driver: DbClient["driver"],
  query: DbClient["query"],
  exec: DbClient["exec"],
): DbClient {
  const tx: DbClient = {
    driver,
    query,
    exec,
    async withTransaction<T>(fn: (nested: DbClient) => Promise<T>): Promise<T> {
      return fn(tx);
    },
    async close(): Promise<void> {},
  };
  return tx;
}

export async function createDbClient(options: CreateDbOptions = {}): Promise<DbClient> {
  const databaseUrl = options.databaseUrl?.trim();
  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const root: DbClient = {
      driver: "postgres",
      async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
        const active = txStorage.getStore();
        if (active && active !== root) return active.query<T>(sql, params);
        const res = await pool.query(sql, params);
        return {
          rows: res.rows as T[],
          rowCount: res.rowCount ?? res.rows.length,
        };
      },
      async exec(sql: string): Promise<void> {
        const active = txStorage.getStore();
        if (active && active !== root) {
          await active.exec(sql);
          return;
        }
        await pool.query(sql);
      },
      async withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
        const active = txStorage.getStore();
        if (active) return fn(active);
        const client = await pool.connect();
        const tx = wrapTransactionClient(
          "postgres",
          async <TRow = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
            const res = await client.query(sql, params);
            return {
              rows: res.rows as TRow[],
              rowCount: res.rowCount ?? res.rows.length,
            };
          },
          async (sql: string) => {
            await client.query(sql);
          },
        );
        try {
          await client.query("begin");
          const result = await txStorage.run(tx, () => fn(tx));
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
    };
    return root;
  }

  const dataDir = options.pgliteDataDir?.trim();
  if (dataDir && dataDir !== "memory://") clearUninitializedPgliteLock(dataDir);
  const pglite = dataDir && dataDir !== "memory://" ? new PGlite(dataDir) : new PGlite();
  await pglite.waitReady;

  const root: DbClient = {
    driver: "pglite",
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const active = txStorage.getStore();
      if (active && active !== root) return active.query<T>(sql, params);
      const res = await pglite.query<T>(sql, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
    async exec(sql: string): Promise<void> {
      const active = txStorage.getStore();
      if (active && active !== root) {
        await active.exec(sql);
        return;
      }
      await pglite.exec(sql);
    },
    async withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      const active = txStorage.getStore();
      if (active) return fn(active);
      return pglite.transaction(async (pgTx: Transaction) => {
        const tx = wrapTransactionClient(
          "pglite",
          async <TRow = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
            const res = await pgTx.query<TRow>(sql, params);
            return {
              rows: res.rows,
              rowCount: res.affectedRows ?? res.rows.length,
            };
          },
          async (sql: string) => {
            await pgTx.exec(sql);
          },
        );
        return txStorage.run(tx, () => fn(tx));
      });
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };
  return root;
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
    await db.withTransaction(async (tx) => {
      await tx.exec(migration.sql);
      await tx.query("insert into open_mcp_migrations (id) values ($1) on conflict (id) do nothing", [migration.id]);
    });
    newlyApplied.push(migration.id);
  }

  return newlyApplied;
}

export async function pendingMigrationIds(db: DbClient, migrations: DbMigration[]): Promise<string[]> {
  await db.exec(`
    create table if not exists open_mcp_migrations (
      id text primary key,
      applied_at timestamptz not null default now()
    );
  `);
  const appliedRows = await db.query<{ id: string }>("select id from open_mcp_migrations");
  const applied = new Set(appliedRows.rows.map((r) => r.id));
  return migrations.filter((migration) => !applied.has(migration.id)).map((migration) => migration.id);
}
