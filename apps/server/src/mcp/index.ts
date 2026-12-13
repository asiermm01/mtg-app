import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrate.js';
import { seedSettings } from '../db/seed.js';
import { createMcpServer } from './server.js';

// Punto de entrada del conector MCP por stdio. Importante: nada debe escribir en stdout salvo el protocolo.
const config = loadConfig();
const db = openDatabase(config.dbPath);
runMigrations(db);
seedSettings(db);
const server = createMcpServer(db);
await server.connect(new StdioServerTransport());
process.stderr.write(`mtg-app MCP listo (${config.dbPath})\n`);
