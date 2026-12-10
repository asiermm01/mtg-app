import { DEFAULT_SETTINGS } from '@mtg/shared';
import type { Db } from './connection.js';

/** Inserta los ajustes por defecto sin sobrescribir los que ya existan. */
export function seedSettings(db: Db): void {
  const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  const seed = db.transaction(() => {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      insert.run(key, JSON.stringify(value));
    }
  });
  seed();
}
