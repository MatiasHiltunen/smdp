import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

type PackageManifest = {
  private?: boolean;
  files?: string[];
  style?: string;
  sideEffects?: boolean | string[];
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  bundledDependencies?: string[] | Record<string, string>;
  bundleDependencies?: string[] | Record<string, string>;
  exports?: unknown;
  scripts?: Record<string, string>;
};

const manifest = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as PackageManifest;

function collectExportTargets(value: unknown, targets: string[] = []): string[] {
  if (typeof value === 'string') {
    targets.push(value);
  } else if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const nested of Object.values(value)) collectExportTargets(nested, targets);
  }
  return targets;
}

test('release manifest has no consumer dependency channels', () => {
  assert.deepEqual(manifest.dependencies ?? {}, {});
  assert.deepEqual(manifest.peerDependencies ?? {}, {});
  assert.deepEqual(manifest.optionalDependencies ?? {}, {});
  assert.deepEqual(manifest.bundledDependencies ?? {}, {});
  assert.deepEqual(manifest.bundleDependencies ?? {}, {});
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.scripts?.preinstall, undefined);
  assert.equal(manifest.scripts?.install, undefined);
  assert.equal(manifest.scripts?.postinstall, undefined);
});

test('release manifest exposes only isolated built artifacts', () => {
  assert.deepEqual(manifest.files, ['lib-dist']);
  assert.equal(manifest.style, './lib-dist/style.css');
  assert.deepEqual(manifest.sideEffects, ['./lib-dist/style.css']);
  const targets = collectExportTargets(manifest.exports);
  assert.ok(targets.includes('./lib-dist/math.js'));
  assert.ok(targets.includes('./lib-dist/style.css'));
  for (const target of targets) {
    if (target === './package.json') continue;
    assert.match(target, /^\.\/lib-dist\//);
    assert.ok(!target.endsWith('.ts') || target.endsWith('.d.ts'));
  }
});
