// Zips dist/ for Oscar: implementation-atomiser-<version>.zip, whose top folder is always
// "implementation-atomiser". The manifest's fixed "key" keeps the extension ID (and so its saved
// data) the same whichever folder a build is loaded from. Usage: node scripts/zip.mjs [outDir]
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const version = JSON.parse(readFileSync('dist/manifest.json', 'utf8')).version;
const outDir = resolve(process.argv[2] ?? '.');
const out = join(outDir, `implementation-atomiser-${version}.zip`);
const tmp = mkdtempSync(join(tmpdir(), 'ia-zip-'));
cpSync('dist', join(tmp, 'implementation-atomiser'), { recursive: true });
rmSync(out, { force: true });
execFileSync('zip', ['-qr', out, 'implementation-atomiser'], { cwd: tmp });
rmSync(tmp, { recursive: true, force: true });
console.log(out);
