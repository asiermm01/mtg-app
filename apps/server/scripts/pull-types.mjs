// Regenera los tipos de Drizzle (src/db/schema.ts y relations.ts) desde la base de datos migrada.
// Uso: npm run db:migrate && npm run db:types -w @mtg/server
import { execSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

execSync('npx drizzle-kit pull', { stdio: 'inherit' });
for (const file of ['schema.ts', 'relations.ts']) {
  copyFileSync(`drizzle/${file}`, `src/db/${file}`);
}
// drizzle-kit 0.31 introspecta mal las restricciones CHECK de SQLite (paréntesis cortados y en la
// tabla equivocada). Las CHECK ya las aplica la base de datos desde las migraciones SQL, así que
// se eliminan de los tipos generados.
const schemaPath = 'src/db/schema.ts';
const cleaned = readFileSync(schemaPath, 'utf8')
  .split('\n')
  .filter((line) => !/^\s*check\(/.test(line))
  .join('\n');
writeFileSync(schemaPath, `// Generado con scripts/pull-types.mjs. No editar a mano.\n${cleaned}`);
// Node con módulos ES exige la extensión .js en las importaciones relativas.
const relationsPath = 'src/db/relations.ts';
writeFileSync(
  relationsPath,
  readFileSync(relationsPath, 'utf8').replace('from "./schema"', 'from "./schema.js"'),
);
rmSync('drizzle', { recursive: true, force: true });
console.log('Tipos de Drizzle actualizados en src/db/.');
