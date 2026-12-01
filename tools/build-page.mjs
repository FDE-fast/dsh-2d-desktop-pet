// Bundles pet/src/pet.ts into a single standalone page script.
//
// The page imports the editor's live modules through the repository's `/src/...` absolute
// specifiers, which only a Vite dev server resolves. This build rewrites those to files on
// disk and bundles the runtime, so the pet renders without any server from the repository:
// only a packed <project>.mavatar file is needed at run time.
//
// Usage: node tools/build-page.mjs [<path to mesh-avatar-studio>]
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(here, '..');

const candidates = [
  process.argv[2],
  process.env.MESH_AVATAR_REPO,
  join(plugin, '..', 'mesh-avatar-studio'),
  join(plugin, '..', '..', 'mesh-avatar-studio'),
].filter(Boolean);

const repo = candidates.find((path) => existsSync(join(path, 'packages', 'runtime', 'src', 'index.ts')));
if (!repo) {
  console.error('build-page: cannot find mesh-avatar-studio. Pass its path as the first argument.');
  process.exit(1);
}

// esbuild lives in the repository's node_modules; load it from there so this script needs no
// install of its own.
const esbuildEntry = join(repo, 'node_modules', 'esbuild', 'lib', 'main.js');
if (!existsSync(esbuildEntry)) {
  console.error(`build-page: esbuild not found in ${repo}. Run pnpm install in the repository first.`);
  process.exit(1);
}
const { build } = await import(pathToFileURL(esbuildEntry).href);

const runtimeSource = join(repo, 'packages', 'runtime', 'src', 'index.ts');

try {
  await build({
    entryPoints: [join(plugin, 'pet', 'src', 'pet.ts')],
    outfile: join(plugin, 'pet', 'page', 'pet.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome110'],
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'silent',
    alias: { 'mesh-avatar': runtimeSource },
    plugins: [
      {
        name: 'repo-src',
        setup(context) {
          // `/src/live/avatar-view` -> <repo>/src/live/avatar-view.ts
          context.onResolve({ filter: /^\/src\// }, (args) => {
            const base = join(repo, args.path.slice(1));
            for (const suffix of ['', '.ts', '.tsx', '/index.ts']) {
              const candidate = base + suffix;
              if (existsSync(candidate) && statSync(candidate).isFile()) return { path: candidate };
            }
            return { path: base, errors: [{ text: `cannot resolve ${args.path}` }] };
          });
        },
      },
    ],
  });
} catch (error) {
  for (const item of error?.errors ?? []) {
    console.error(`build-page: ${item.text}${item.location ? ` (${item.location.file}:${item.location.line})` : ''}`);
  }
  console.error('build-page: bundle failed');
  process.exit(1);
}

console.log(`build-page: wrote pet/page/pet.js from ${repo}`);
