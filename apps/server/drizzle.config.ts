import { defineConfig } from 'drizzle-kit';

// Las migraciones se escriben en SQL (apps/server/migrations).
// Este archivo solo sirve para regenerar los tipos de Drizzle desde la base de datos:
//   npm run db:migrate && npm run db:types -w @mtg/server
export default defineConfig({
  dialect: 'sqlite',
  out: './drizzle',
  schema: './src/db/schema.ts',
  dbCredentials: {
    url: '../../data/mtg.db',
  },
});
