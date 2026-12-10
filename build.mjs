// Builds the unpacked extension into dist/. Usage: node build.mjs [--watch]
import { build, context } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const watch = process.argv.includes('--watch');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const out = 'dist';

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/fonts`, { recursive: true });

// Static files, with the version taken from package.json.
cpSync('static', out, { recursive: true });
const manifest = JSON.parse(readFileSync('static/manifest.json', 'utf8'));
manifest.version = pkg.version;
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n');

// Fonts ship inside the extension, so the panel never calls a font server.
cpSync('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', `${out}/fonts/inter.woff2`);
cpSync('node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2', `${out}/fonts/jetbrains-mono-400.woff2`);
cpSync('node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff2', `${out}/fonts/jetbrains-mono-500.woff2`);
// Both fonts are under the SIL Open Font License, which travels with them.
cpSync('node_modules/@fontsource-variable/inter/LICENSE', `${out}/fonts/LICENSE-Inter.txt`);
cpSync('node_modules/@fontsource/jetbrains-mono/LICENSE', `${out}/fonts/LICENSE-JetBrains-Mono.txt`);

const options = {
  entryPoints: {
    background: 'src/background/index.ts',
    watcher: 'src/content/watcher.ts',
    bridge: 'src/content/bridge.ts',
    panel: 'src/panel/main.tsx',
  },
  outdir: out,
  bundle: true,
  format: 'iife',
  target: 'chrome116',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  legalComments: 'none',
  logLevel: 'info',
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
