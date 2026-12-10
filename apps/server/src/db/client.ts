import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { Db } from './connection.js';
import * as relations from './relations.js';
import * as schema from './schema.js';

/** Cliente de Drizzle con tipos generados desde el esquema (ver scripts/pull-types.mjs). */
export function createOrm(db: Db) {
  return drizzle(db, { schema: { ...schema, ...relations } });
}

export type Orm = ReturnType<typeof createOrm>;
export { schema };
