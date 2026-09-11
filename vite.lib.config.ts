import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const sourceRoot = resolve(root, 'src');

function normalizeModuleId(id: string): string {
  const query = id.indexOf('?');
  return (query === -1 ? id : id.slice(0, query)).replaceAll('\\', '/');
}

function isWithinSourceRoot(id: string): boolean {
  if (!isAbsolute(id)) return false;
  const pathFromSource = relative(sourceRoot, id);
  return pathFromSource === '' || (!pathFromSource.startsWith(`..${sep}`) && pathFromSource !== '..');
}

function isApplicationSource(id: string): boolean {
  const pathFromSource = relative(sourceRoot, id).replaceAll('\\', '/');
  return (
    pathFromSource === 'main.ts' ||
    pathFromSource === 'style.css' ||
    pathFromSource === 'style-modern.css' ||
    pathFromSource.startsWith('client/') ||
    pathFromSource.startsWith('assets/')
  );
}

/**
 * Keep the zero-runtime-dependency promise enforceable at bundle time.
 * Every emitted module must come from this repository's src/ directory, and
 * every emitted import must resolve to another file in the same bundle.
 */
function firstPartyOnly(label: string): Plugin {
  return {
    name: `smdp-first-party-only-${label}`,
    generateBundle(_options, bundle) {
      const emittedFiles = new Set(Object.keys(bundle).map((name) => name.replace(/^\.\//, '')));

      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;

        for (const rawId of Object.keys(output.modules)) {
          const id = normalizeModuleId(rawId);
          if (id.includes('/node_modules/')) {
            this.error(`External package code reached ${output.fileName}: ${id}`);
          }
          // Vite 8 synthesizes this namespace-object helper during ESM code
          // splitting. It has no imports and is compiler output rather than a
          // package module. Every other virtual or out-of-tree module remains
          // forbidden.
          const isRolldownRuntime = id === '\0rolldown/runtime.js';
          if (
            (id.startsWith('\0') && !isRolldownRuntime) ||
            (!id.startsWith('\0') && !isWithinSourceRoot(id))
          ) {
            this.error(`Non-project runtime module reached ${output.fileName}: ${id}`);
          }
          if (isApplicationSource(id)) {
            this.error(`Application source reached ${output.fileName}: ${id}`);
          }
        }

        for (const specifier of [...output.imports, ...output.dynamicImports]) {
          const emittedName = specifier.replace(/^\.\//, '');
          if (!emittedFiles.has(emittedName)) {
            this.error(`Unresolved or external import in ${output.fileName}: ${specifier}`);
          }
        }
      }
    },
  };
}

export default defineConfig({
  root,
  base: './',
  publicDir: false,
  plugins: [firstPartyOnly('library')],
  worker: {
    format: 'es',
    plugins: () => [firstPartyOnly('worker')],
    rolldownOptions: {
      output: {
        entryFileNames: 'workers/[name]-[hash].js',
        chunkFileNames: 'workers/chunks/[name]-[hash].js',
        assetFileNames: 'workers/assets/[name]-[hash][extname]',
      },
    },
  },
  build: {
    outDir: 'lib-dist',
    emptyOutDir: true,
    target: 'es2022',
    minify: 'oxc',
    sourcemap: true,
    cssCodeSplit: true,
    copyPublicDir: false,
    lib: {
      entry: {
        index: resolve(root, 'src/parser/index.ts'),
        highlight: resolve(root, 'src/highlight/index.ts'),
        diagram: resolve(root, 'src/diagram/index.ts'),
        math: resolve(root, 'src/math/index.ts'),
        canvas: resolve(root, 'src/parser/canvas-renderer.ts'),
        pdf: resolve(root, 'src/parser/pdf-renderer.ts'),
        theme: resolve(root, 'src/theme/index.ts'),
        wasm: resolve(root, 'src/wasm/index.ts'),
        style: resolve(root, 'src/library.css'),
      },
      formats: ['es'],
      fileName: (_format, entryName) => `${entryName}.js`,
      cssFileName: 'style',
    },
    rolldownOptions: {
      external: [],
      output: {
        chunkFileNames: 'chunks/[name]-[hash].js',
        // The stylesheet is a public subpath, so its package-relative URL must
        // remain stable across builds. Other library assets are rejected by
        // the release verifier unless they are explicitly supported there.
        assetFileNames: '[name][extname]',
      },
    },
  },
});
