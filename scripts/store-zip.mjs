// Zips dist/ for the Chrome Web Store: implementation-atomiser-<version>-store.zip, with manifest.json
// at the zip's root (the Store wants no top folder) and without the manifest's "key". The Store
// gives the item its own key and ID; the Developer Dashboard's Package tab shows that public key,
// and static/manifest.json's "key" should hold it so unpacked builds share the Store's ID (and so
// its saved data). Run npm run build first. Usage: node scripts/store-zip.mjs [outDir]
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
delete manifest.key;
for (const list of [manifest.host_permissions, manifest.optional_host_permissions]) {
  if (list?.some((p) => p.includes('localhost'))) throw new Error('A test build (localhost access) must not go to the Store.');
}
const outDir = resolve(process.argv[2] ?? '.');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `implementation-atomiser-${manifest.version}-store.zip`);
const tmp = mkdtempSync(join(tmpdir(), 'ia-store-'));
cpSync('dist', tmp, { recursive: true });
writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
rmSync(out, { force: true });
execFileSync('zip', ['-qrX', out, '.'], { cwd: tmp });
rmSync(tmp, { recursive: true, force: true });
console.log(out);
