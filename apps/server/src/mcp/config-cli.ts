import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// npm run mcp:config → muestra la configuración exacta para conectar el conector en este ordenador.
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const entry = resolve(here, 'index.ts');
const tsx = resolve(root, 'node_modules/tsx/dist/cli.mjs');
const node = process.execPath;
const json = { mcpServers: { 'mtg-app': { command: node, args: [tsx, entry] } } };
console.log(
  '\n1) App de escritorio de Claude: Ajustes › Desarrollador › Editar configuración, y añade dentro de claude_desktop_config.json:\n',
);
console.log(JSON.stringify(json, null, 2));
console.log('\n   Después cierra y vuelve a abrir la app de Claude.\n');
console.log('2) Claude Code: ejecuta este comando una vez:\n');
console.log(`   claude mcp add --scope user mtg-app -- "${node}" "${tsx}" "${entry}"\n`);
