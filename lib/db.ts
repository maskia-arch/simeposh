import { Pool } from 'pg';
import fs from 'fs';
import path from 'path';

import { standaloneStore } from './test-store';

let pool: Pool | null = null;
let migrationsRun: Promise<void> | null = null;

export function getPool(): Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      if (process.env.NEXT_PUBLIC_IS_TESTENV === 'true') {
        // Return dummy pool for testenv native mode
        return {
          query: async (text: string, params?: any[]) => standaloneStore.query(text, params),
          connect: async () => ({
            query: async (text: string, params?: any[]) => standaloneStore.query(text, params),
            release: () => {},
          }),
        } as any;
      }
      throw new Error('DATABASE_URL environment variable is not set');
    }
    pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
  }
  return pool;
}

async function runMigrations() {
  const p = getPool();
  
  // 1. Create migrations table if not exists
  await p.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version VARCHAR(255) PRIMARY KEY,
      run_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Ensure newsletter_consent column exists
  try {
    await p.query(`
      ALTER TABLE public.users ADD COLUMN IF NOT EXISTS newsletter_consent BOOLEAN DEFAULT FALSE;
    `);
  } catch (err: any) {
    console.error('[Migrations] Failed to ensure users.newsletter_consent column:', err.message);
  }

  // 2. Read migration files
  const migrationsDir = path.join(process.cwd(), 'supabase', 'migrations');
  if (!fs.existsSync(migrationsDir)) {
    return;
  }

  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();

  const { rows: completedRows } = await p.query('SELECT version FROM public.schema_migrations');
  const completedVersions = new Set(completedRows.map((r: any) => r.version));

  for (const file of files) {
    try {
      if (!completedVersions.has(file)) {
        console.log(`[Migrations] Running migration: ${file}...`);
        const filePath = path.join(migrationsDir, file);
        const sql = fs.readFileSync(filePath, 'utf8');
        
        const client = await p.connect();
        try {
          await client.query('BEGIN');
          await client.query(sql);
          await client.query(
            'INSERT INTO public.schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
            [file]
          );
          await client.query('COMMIT');
          console.log(`[Migrations] Migration ${file} completed successfully.`);
        } catch (err: any) {
          await client.query('ROLLBACK');
          console.error(`[Migrations] Migration ${file} failed:`, err.message);
        } finally {
          client.release();
        }
      }
    } catch (err: any) {
      console.error(`[Migrations] Error checking status for ${file}:`, err.message);
    }
  }
}

export function ensureMigrations(): Promise<void> {
  if (!migrationsRun) {
    migrationsRun = runMigrations().catch((err) => {
      console.error('[Migrations] Auto-migration unexpected failure:', err);
    });
  }
  return migrationsRun;
}

export async function query<T = any>(text: string, params?: any[]): Promise<{ rows: T[]; rowCount: number | null; [key: string]: any }> {
  // Auto-run migrations on startup/first query (failsafe)
  try {
    await ensureMigrations();
  } catch (err) {
    console.error('[SQL Error] Migration initialization failed, continuing query:', err);
  }

  const start = Date.now();
  try {
    const res = await getPool().query(text, params);
    const duration = Date.now() - start;
    if (process.env.DEBUG_SQL === 'true') {
      console.log(`[SQL Query] Executed in ${duration}ms`);
    }
    return res;
  } catch (err: any) {
    if (process.env.NEXT_PUBLIC_IS_TESTENV === 'true') {
      // In standalone testenv without Docker Postgres, use in-memory test store
      return standaloneStore.query(text, params);
    }
    console.error(`[SQL Error] Failed to execute query`, err);
    throw err;
  }
}
