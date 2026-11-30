import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function isTransientDisconnectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: string; message?: string };
  const code = String(record.code || '');
  const message = String(record.message || '');
  return (
    message.includes('Connection terminated unexpectedly') ||
    message.includes('Connection terminated') ||
    message.includes('Client has encountered a connection error') ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === '08000' ||
    code === '08003' ||
    code === '08006'
  );
}

function buildPoolConfig(): PoolConfig {
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const maxConnections = process.env.VERCEL ? 5 : 10;
  const idleTimeoutMillis = process.env.VERCEL ? 10000 : 15000;

  if (connectionString) {
    const isLocalHost =
      connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
    const useSsl = process.env.SQL_SSL === 'true' || (!isLocalHost && process.env.SQL_SSL !== 'false');

    return {
      connectionString,
      max: maxConnections,
      idleTimeoutMillis,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
      allowExitOnIdle: Boolean(process.env.VERCEL),
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    };
  }

  const host = process.env.SQL_HOST;
  const port = process.env.SQL_PORT ? Number(process.env.SQL_PORT) : 5432;
  const useSsl = process.env.SQL_SSL === 'true';

  return {
    host,
    port,
    user: process.env.SQL_USER,
    password: process.env.SQL_PASSWORD,
    database: process.env.SQL_DB_NAME,
    max: maxConnections,
    idleTimeoutMillis,
    connectionTimeoutMillis: 15000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
    allowExitOnIdle: Boolean(process.env.VERCEL),
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
  };
}

export const createPool = () => {
  if (!global._postgresPool) {
    const pgPool = new Pool(buildPoolConfig());

    pgPool.on('error', (err) => {
      // pg.Pool automatically discards the broken idle client and opens a fresh one on the next query.
      if (isTransientDisconnectError(err)) {
        return;
      }
      console.warn('SQL pool client warning:', err?.message || 'Unknown pool error');
    });

    pgPool.on('connect', (client) => {
      client.on('error', (err) => {
        if (!isTransientDisconnectError(err)) {
          console.warn('SQL client connection warning:', err?.message || 'Unknown client error');
        }
      });
    });

    global._postgresPool = pgPool;
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
export { pool };
