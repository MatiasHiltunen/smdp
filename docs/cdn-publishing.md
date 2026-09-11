# CDN and npm publishing

The library package is built separately from the demonstration application.
`npm run build` continues to build the application into `dist/`, while
`npm run build:lib` writes only publishable ESM and declarations to
`lib-dist/`. The npm `files` allowlist exposes only `lib-dist/` plus npm's
mandatory package metadata, README, and license files.

## Zero-runtime-dependency contract

A release must satisfy all of the following:

- no npm runtime, peer, optional, or bundled dependencies;
- no module originating from `node_modules` in an emitted JavaScript chunk;
- no bare or remote import in JavaScript or declarations;
- every generated worker or other `import.meta.url` asset resolves inside the
  same package version;
- every checked-in or emitted WebAssembly module has an empty import table;
- no application, test, benchmark, source TypeScript, experimental page, or
  generated `output/` file is present in the npm tarball;
- no package code fetches third-party scripts, styles, fonts, or WebAssembly.

Images and other resources explicitly referenced by a consumer's Markdown are
document inputs, not library dependencies. Browser platform APIs such as DOM,
Canvas, WebAssembly, and CompressionStream are runtime capabilities rather
than packages. Build tools in `devDependencies` are not installed for users of
the package and are not allowed into the emitted module graph.

The build configuration enforces first-party module provenance while bundling.
The post-build verifier independently checks the emitted imports, declarations,
source maps, package export targets, WASM imports, and optional npm dry-run
manifest.

## Local release candidate checks

Run:

```sh
npm test
npm run verify:package
```

`verify:package` performs a clean library build, creates the npm tarball with
scripts disabled, installs it into a temporary consumer with no lockfile or
registry audit, checks that `smdp` is the only installed package, and imports
all 11 JavaScript entry points. It also type-checks those public subpaths from
the installed tarball using strict NodeNext resolution. Review its final
artifact and file counts before publishing. A real release workflow must
additionally run two-origin browser tests so that direct CDN imports, workers,
CSP behavior, and network requests are exercised.

## Versioned CDN entry points

After an npm release, use an exact version in production:

```js
import { MDParser, u8 } from "https://cdn.jsdelivr.net/npm/smdp@0.1.0-alpha.1/lib-dist/index.js";
import { renderDiagramToSvg } from "https://cdn.jsdelivr.net/npm/smdp@0.1.0-alpha.1/lib-dist/diagram.js";
import { renderMathToSvg } from "https://cdn.jsdelivr.net/npm/smdp@0.1.0-alpha.1/lib-dist/math.js";
```

Load the document-only stylesheet from HTML:

```html
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/smdp@0.1.0-alpha.1/lib-dist/style.css">
```

Bundler-based consumers can instead import `smdp/style.css`.

The equivalent UNPKG base is
`https://unpkg.com/smdp@0.1.0-alpha.1/`. Avoid `@latest` for deployed
applications. The top-level `jsdelivr` and `unpkg` manifest fields select
`lib-dist/index.js` for tools that honor a package's default CDN entry.

A direct cross-origin CDN import keeps Canvas rendering on the main thread,
because browsers require module workers to be same-origin. Bundlers and
self-hosted same-origin deployments can use the emitted worker asset. Set
`canvasWorker: false` explicitly when deploying under a strict Content Security
Policy that does not allow module workers.

## Publication boundary

The `next` npm tag is configured for the prerelease phase. Do not change it to
`latest` until Mermaid and Math compatibility tests, Canvas cross-origin worker
tests, PDF visual verification, and the packed-tarball consumer tests pass.
Publishing should run from a clean tagged checkout with npm Trusted Publishing
and provenance rather than a long-lived registry token.
