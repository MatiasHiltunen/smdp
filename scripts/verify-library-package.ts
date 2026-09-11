import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';

type JsonObject = Record<string, unknown>;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const libraryDirectoryName = 'lib-dist';
const libraryDirectory = resolve(root, libraryDirectoryName);
const verifyPack = process.argv.includes('--pack');
const errors: string[] = [];

function report(message: string): void {
  errors.push(message);
}

function summarizeSpecifier(specifier: string): string {
  return specifier.length <= 180
    ? specifier
    : `${specifier.slice(0, 140)}... (${specifier.length} characters)`;
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJson(path: string): JsonObject {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(parsed)) throw new Error(`${path} does not contain a JSON object`);
  return parsed;
}

function walkFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function collectStrings(value: unknown, output: string[]): void {
  if (typeof value === 'string') {
    output.push(value);
    return;
  }
  if (!isRecord(value)) return;
  for (const nested of Object.values(value)) collectStrings(nested, output);
}

function nonEmptyDependencyField(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return isRecord(value) && Object.keys(value).length > 0;
}

function resolveLocalSpecifier(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.js`,
    `${base}.d.ts`,
    join(base, 'index.js'),
    join(base, 'index.d.ts'),
  ];
  if (specifier.endsWith('.js')) candidates.unshift(`${base.slice(0, -3)}.d.ts`);
  if (specifier.endsWith('.mjs')) candidates.unshift(`${base.slice(0, -4)}.d.mts`);
  if (specifier.endsWith('.cjs')) candidates.unshift(`${base.slice(0, -4)}.d.cts`);
  return candidates.find((candidate) => {
    const pathFromLibrary = relative(libraryDirectory, candidate);
    const isInsideLibrary =
      pathFromLibrary === '' ||
      (pathFromLibrary !== '..' && !pathFromLibrary.startsWith(`..${sep}`));
    return isInsideLibrary && existsSync(candidate) && statSync(candidate).isFile();
  });
}

function isPackageRelativeAssetSpecifier(specifier: string): boolean {
  return (
    specifier.length > 0 &&
    !specifier.startsWith('/') &&
    !specifier.startsWith('\\') &&
    !/^[a-z][a-z0-9+.-]*:/i.test(specifier)
  );
}

function unwrapEmptyStringConcatenation(expression: ts.Expression): ts.Expression {
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    ts.isStringLiteral(expression.left) &&
    expression.left.text === ''
  ) {
    return expression.right;
  }
  return expression;
}

function isImportMetaUrl(expression: ts.Expression, sourceFile: ts.SourceFile): boolean {
  return unwrapEmptyStringConcatenation(expression).getText(sourceFile) === 'import.meta.url';
}

function importMetaAssetSpecifier(
  expression: ts.Expression,
  sourceFile: ts.SourceFile,
): string | undefined {
  const unwrapped = unwrapEmptyStringConcatenation(expression);
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  if (
    ts.isPropertyAccessExpression(unwrapped) &&
    unwrapped.name.text === 'href' &&
    ts.isNewExpression(unwrapped.expression) &&
    ts.isIdentifier(unwrapped.expression.expression) &&
    unwrapped.expression.expression.text === 'URL' &&
    unwrapped.expression.arguments?.length === 2 &&
    isImportMetaUrl(unwrapped.expression.arguments[1]!, sourceFile)
  ) {
    const nestedAsset = unwrapped.expression.arguments[0];
    if (nestedAsset && (ts.isStringLiteral(nestedAsset) || ts.isNoSubstitutionTemplateLiteral(nestedAsset))) {
      return nestedAsset.text;
    }
  }
  return undefined;
}

function inspectImports(path: string, source: string): {
  specifiers: string[];
  importMetaAssets: string[];
  hasNonLiteralDynamicImport: boolean;
  hasNonLiteralImportMetaAsset: boolean;
} {
  const specifiers: string[] = [];
  const importMetaAssets: string[] = [];
  let hasNonLiteralDynamicImport = false;
  let hasNonLiteralImportMetaAsset = false;
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS,
  );

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      if (
        node.arguments.length === 1 &&
        argument &&
        (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))
      ) {
        specifiers.push(argument.text);
      } else {
        hasNonLiteralDynamicImport = true;
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      specifiers.push(node.argument.literal.text);
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'URL' &&
      node.arguments &&
      node.arguments.length >= 2 &&
      node.arguments[1] &&
      isImportMetaUrl(node.arguments[1], sourceFile)
    ) {
      const asset = importMetaAssetSpecifier(node.arguments[0]!, sourceFile);
      if (asset !== undefined) {
        importMetaAssets.push(asset);
      } else {
        hasNonLiteralImportMetaAsset = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return {
    specifiers,
    importMetaAssets,
    hasNonLiteralDynamicImport,
    hasNonLiteralImportMetaAsset,
  };
}

function verifyManifest(packageJson: JsonObject): string[] {
  const dependencyFields = [
    'dependencies',
    'peerDependencies',
    'optionalDependencies',
    'bundledDependencies',
    'bundleDependencies',
  ];
  for (const field of dependencyFields) {
    if (nonEmptyDependencyField(packageJson[field])) {
      report(`package.json ${field} must be absent or empty`);
    }
  }

  const scripts = isRecord(packageJson.scripts) ? packageJson.scripts : {};
  for (const lifecycle of ['preinstall', 'install', 'postinstall']) {
    if (scripts[lifecycle] !== undefined) {
      report(`package.json must not define the ${lifecycle} lifecycle script`);
    }
  }

  if (packageJson.private === true) report('package.json is still private');
  if (JSON.stringify(packageJson.files) !== JSON.stringify([libraryDirectoryName])) {
    report(`package.json files must be exactly ["${libraryDirectoryName}"]`);
  }

  const exportMap = isRecord(packageJson.exports) ? packageJson.exports : {};
  for (const subpath of [
    '.',
    './parser',
    './highlight',
    './diagram',
    './math',
    './canvas',
    './parser/canvas',
    './pdf',
    './parser/pdf',
    './theme',
    './wasm',
    './style.css',
  ]) {
    if (exportMap[subpath] === undefined) report(`package.json is missing the ${subpath} export`);
  }

  const targets: string[] = [];
  collectStrings(packageJson.exports, targets);
  for (const field of ['types', 'module', 'jsdelivr', 'unpkg', 'style']) {
    collectStrings(packageJson[field], targets);
  }

  if (packageJson.style !== `./${libraryDirectoryName}/style.css`) {
    report(`package.json style must point to ./${libraryDirectoryName}/style.css`);
  }
  if (JSON.stringify(packageJson.sideEffects) !== JSON.stringify([`./${libraryDirectoryName}/style.css`])) {
    report('package.json sideEffects must contain only the published document stylesheet');
  }

  for (const target of new Set(targets)) {
    if (target === './package.json') continue;
    if (!target.startsWith(`./${libraryDirectoryName}/`)) {
      report(`Published entry escapes ${libraryDirectoryName}: ${target}`);
      continue;
    }
    if (target.endsWith('.ts') && !target.endsWith('.d.ts')) {
      report(`Published entry points at TypeScript source: ${target}`);
    }
    if (!existsSync(resolve(root, target))) report(`Published entry does not exist: ${target}`);
  }
  return targets;
}

function verifyBuildFiles(files: string[]): void {
  if (files.length === 0) {
    report(`${libraryDirectoryName} is missing or empty; run npm run build:lib`);
    return;
  }

  const allowedSuffixes = ['.js', '.js.map', '.d.ts', '.d.ts.map', '.css', '.css.map', '.wasm'];
  for (const file of files) {
    const packagePath = relative(root, file).replaceAll('\\', '/');
    if (!allowedSuffixes.some((suffix) => packagePath.endsWith(suffix))) {
      report(`Unexpected library artifact: ${packagePath}`);
    }
    if (
      packagePath.includes('/client/') ||
      packagePath.includes('/tests/') ||
      packagePath.includes('/bench/') ||
      packagePath.includes('/public/') ||
      packagePath.includes('/experimental/') ||
      packagePath.includes('/output/')
    ) {
      report(`Application or development file reached the library build: ${packagePath}`);
    }
    if (packagePath.endsWith('.ts') && !packagePath.endsWith('.d.ts')) {
      report(`TypeScript source reached the library build: ${packagePath}`);
    }

    if (packagePath.endsWith('.js') || packagePath.endsWith('.d.ts')) {
      const source = readFileSync(file, 'utf8');
      const imports = inspectImports(file, source);
      if (imports.hasNonLiteralDynamicImport) {
        report(`Non-literal dynamic import in ${packagePath}`);
      }
      if (imports.hasNonLiteralImportMetaAsset) {
        report(`Non-literal import.meta asset in ${packagePath}`);
      }
      for (const specifier of imports.specifiers) {
        if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
          report(`Bare or remote import in ${packagePath}: ${summarizeSpecifier(specifier)}`);
          continue;
        }
        if (
          packagePath.endsWith('.d.ts') &&
          !/\.(?:[cm]?js|json)(?:[?#].*)?$/i.test(specifier)
        ) {
          report(`NodeNext-incompatible declaration import in ${packagePath}: ${specifier}`);
          continue;
        }
        if (!resolveLocalSpecifier(file, specifier)) {
          report(`Import leaves an unresolved package-local dependency in ${packagePath}: ${specifier}`);
        }
      }
      if (packagePath.endsWith('.js')) {
        for (const specifier of imports.importMetaAssets) {
          if (!isPackageRelativeAssetSpecifier(specifier)) {
            report(
              `Absolute or remote import.meta asset in ${packagePath}: ${summarizeSpecifier(specifier)}`,
            );
            continue;
          }
          if (!resolveLocalSpecifier(file, specifier)) {
            report(`Missing import.meta asset in ${packagePath}: ${specifier}`);
          }
        }
      }
    }

    if (packagePath.endsWith('.css')) {
      const source = readFileSync(file, 'utf8');
      if (/\@import\s/i.test(source)) {
        report(`Stylesheet imports another resource in ${packagePath}`);
      }
      for (const match of source.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)) {
        const specifier = match[2]?.trim();
        if (!specifier || specifier.startsWith('data:') || specifier.startsWith('#')) continue;
        if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
          report(`Absolute or remote stylesheet asset in ${packagePath}: ${summarizeSpecifier(specifier)}`);
          continue;
        }
        if (!resolveLocalSpecifier(file, specifier)) {
          report(`Missing stylesheet asset in ${packagePath}: ${specifier}`);
        }
      }
    }

    if (packagePath.endsWith('.map')) {
      const map = readJson(file);
      const sources = Array.isArray(map.sources) ? map.sources : [];
      for (const source of sources) {
        if (typeof source !== 'string') continue;
        const normalized = source.replaceAll('\\', '/');
        if (normalized.includes('/node_modules/')) {
          report(`Source map includes third-party package code in ${packagePath}: ${source}`);
        }
        if (
          normalized.includes('/src/client/') ||
          normalized.endsWith('/src/main.ts') ||
          normalized.endsWith('/src/style.css') ||
          normalized.endsWith('/src/style-modern.css') ||
          normalized.includes('/src/assets/')
        ) {
          report(`Source map includes application code in ${packagePath}: ${source}`);
        }
      }
    }
  }
}

function verifyWasmImports(): number {
  const sourceWasmDirectory = resolve(root, 'src/wasm');
  const sourceWasmFiles = walkFiles(sourceWasmDirectory).filter((file) => file.endsWith('.wasm'));
  const wasmFiles = [
    ...sourceWasmFiles,
    ...walkFiles(libraryDirectory).filter((file) => file.endsWith('.wasm')),
  ];
  const verifyBytes = (file: string, bytes: Uint8Array): void => {
    let module: WebAssembly.Module;
    try {
      module = new WebAssembly.Module(bytes);
    } catch (error) {
      report(
        `Invalid WebAssembly module in ${relative(root, file)}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    const imports = WebAssembly.Module.imports(module);
    if (imports.length > 0) {
      report(`WebAssembly module has runtime imports: ${relative(root, file)} (${JSON.stringify(imports)})`);
    }
  };

  for (const file of wasmFiles) {
    verifyBytes(file, readFileSync(file));
  }

  const readStaticString = (expression: ts.Expression): string | undefined => {
    if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
      return expression.text;
    }
    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = readStaticString(expression.left);
      const right = readStaticString(expression.right);
      if (left !== undefined && right !== undefined) return left + right;
    }
    return undefined;
  };

  for (const sourceFilePath of walkFiles(sourceWasmDirectory).filter((file) => file.endsWith('-binary.ts'))) {
    const source = readFileSync(sourceFilePath, 'utf8');
    const sourceFile = ts.createSourceFile(
      sourceFilePath,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const embedded: string[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text.endsWith('_WASM_BASE64') &&
        node.initializer
      ) {
        const value = readStaticString(node.initializer);
        if (value === undefined) {
          report(`Embedded WebAssembly is not a static string in ${relative(root, sourceFilePath)}`);
        } else {
          embedded.push(value);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    if (embedded.length !== 1) {
      report(`Expected one embedded WebAssembly payload in ${relative(root, sourceFilePath)}, found ${embedded.length}`);
      continue;
    }

    const bytes = Buffer.from(embedded[0]!, 'base64');
    verifyBytes(sourceFilePath, bytes);
    const wasmPath = sourceFilePath.replace(/-binary\.ts$/, '.wasm');
    if (!existsSync(wasmPath)) {
      report(`Embedded WebAssembly has no checked-in binary: ${relative(root, sourceFilePath)}`);
    } else if (!bytes.equals(readFileSync(wasmPath))) {
      report(`Embedded WebAssembly differs from ${relative(root, wasmPath)}`);
    }
  }
  return sourceWasmFiles.length;
}

function verifyTarballContents(): {
  fileCount: number;
  size: number;
  unpackedSize: number;
  consumerEntrypoints: number;
  typecheckedEntrypoints: number;
} {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'smdp-pack-'));
  const cacheDirectory = join(temporaryDirectory, 'cache');
  const packDirectory = join(temporaryDirectory, 'packed');
  const consumerDirectory = join(temporaryDirectory, 'consumer');
  const consumerSpecifiers = [
    'smdp',
    'smdp/parser',
    'smdp/highlight',
    'smdp/diagram',
    'smdp/math',
    'smdp/canvas',
    'smdp/parser/canvas',
    'smdp/pdf',
    'smdp/parser/pdf',
    'smdp/theme',
    'smdp/wasm',
  ];
  mkdirSync(cacheDirectory);
  mkdirSync(packDirectory);
  mkdirSync(consumerDirectory);
  try {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const stdout = execFileSync(
      npm,
      ['pack', '--ignore-scripts', '--json', '--pack-destination', packDirectory],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          npm_config_cache: cacheDirectory,
          npm_config_loglevel: 'error',
        },
      },
    );
    const result: unknown = JSON.parse(stdout);
    const pack = Array.isArray(result) && isRecord(result[0]) ? result[0] : undefined;
    const fileEntries = pack && Array.isArray(pack.files) ? pack.files : [];
    const paths = fileEntries
      .filter(isRecord)
      .map((entry) => entry.path)
      .filter((path): path is string => typeof path === 'string');
    const fixedFiles = new Set(['package.json', 'README.md', 'LICENSE']);

    for (const required of fixedFiles) {
      if (!paths.includes(required)) report(`Required package file is missing from npm tarball: ${required}`);
    }

    for (const path of paths) {
      if (!fixedFiles.has(path) && !path.startsWith(`${libraryDirectoryName}/`)) {
        report(`Unexpected file in npm tarball: ${path}`);
      }
      if (path.endsWith('.ts') && !path.endsWith('.d.ts')) {
        report(`TypeScript source in npm tarball: ${path}`);
      }
      if (/^(src|tests|bench|public|output|scripts)\//.test(path) || path === 'index.html') {
        report(`Application or development path in npm tarball: ${path}`);
      }
    }
    for (const file of walkFiles(libraryDirectory)) {
      const packagePath = relative(root, file).replaceAll('\\', '/');
      if (!paths.includes(packagePath)) report(`Built artifact is missing from npm tarball: ${packagePath}`);
    }

    const filename = typeof pack?.filename === 'string' ? pack.filename : undefined;
    const tarballPath = filename ? resolve(packDirectory, filename) : undefined;
    if (!tarballPath || !existsSync(tarballPath)) {
      report('npm pack did not produce the expected tarball');
    } else {
      writeFileSync(
        resolve(consumerDirectory, 'package.json'),
        `${JSON.stringify({ private: true, type: 'module' }, null, 2)}\n`,
      );
      try {
        execFileSync(
          npm,
          [
            'install',
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--no-package-lock',
            '--no-save',
            tarballPath,
          ],
          {
            cwd: consumerDirectory,
            encoding: 'utf8',
            env: {
              ...process.env,
              npm_config_cache: cacheDirectory,
              npm_config_loglevel: 'error',
            },
          },
        );
      } catch (error) {
        report(`Packed tarball failed to install without scripts: ${error instanceof Error ? error.message : String(error)}`);
      }

      const installedModules = resolve(consumerDirectory, 'node_modules');
      const installedEntries = existsSync(installedModules)
        ? readdirSync(installedModules).filter((entry) => !entry.startsWith('.')).sort()
        : [];
      if (JSON.stringify(installedEntries) !== JSON.stringify(['smdp'])) {
        report(`Packed consumer installed unexpected packages: ${installedEntries.join(', ') || '(none)'}`);
      }
      const nestedModules = resolve(installedModules, 'smdp', 'node_modules');
      if (existsSync(nestedModules) && readdirSync(nestedModules).length > 0) {
        report('Packed consumer contains nested runtime dependencies');
      }

      try {
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '--eval',
            `await Promise.all(${JSON.stringify(consumerSpecifiers)}.map((specifier) => import(specifier)));`,
          ],
          { cwd: consumerDirectory, encoding: 'utf8' },
        );
      } catch (error) {
        report(`Packed consumer entrypoint import failed: ${error instanceof Error ? error.message : String(error)}`);
      }

      const consumerSourcePath = resolve(consumerDirectory, 'consumer.mts');
      const namespaceNames = consumerSpecifiers.map((_specifier, index) => `entry${index}`);
      writeFileSync(
        consumerSourcePath,
        `${consumerSpecifiers
          .map((specifier, index) => `import * as ${namespaceNames[index]} from ${JSON.stringify(specifier)};`)
          .join('\n')}\nvoid [${namespaceNames.join(', ')}];\n`,
      );
      try {
        execFileSync(
          process.execPath,
          [
            resolve(root, 'node_modules/typescript/bin/tsc'),
            '--noEmit',
            '--strict',
            '--skipLibCheck',
            'false',
            '--target',
            'ES2022',
            '--module',
            'NodeNext',
            '--moduleResolution',
            'NodeNext',
            '--lib',
            'ES2022,DOM,DOM.Iterable',
            consumerSourcePath,
          ],
          { cwd: consumerDirectory, encoding: 'utf8' },
        );
      } catch (error) {
        report(`Packed consumer NodeNext type-check failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return {
      fileCount: paths.length,
      size: typeof pack?.size === 'number' ? pack.size : 0,
      unpackedSize: typeof pack?.unpackedSize === 'number' ? pack.unpackedSize : 0,
      consumerEntrypoints: consumerSpecifiers.length,
      typecheckedEntrypoints: consumerSpecifiers.length,
    };
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

const packageJson = readJson(resolve(root, 'package.json'));
verifyManifest(packageJson);
const builtFiles = walkFiles(libraryDirectory);
verifyBuildFiles(builtFiles);
if (!existsSync(resolve(libraryDirectory, 'style.css'))) {
  report('Expected first-party document stylesheet is missing: style.css');
}
const wasmCount = verifyWasmImports();

const importTargets = [
  'index.js',
  'highlight.js',
  'diagram.js',
  'math.js',
  'canvas.js',
  'pdf.js',
  'theme.js',
  'wasm.js',
];
for (const target of importTargets) {
  const path = resolve(libraryDirectory, target);
  if (!existsSync(path)) {
    report(`Expected ESM entry is missing: ${target}`);
    continue;
  }
  if (statSync(path).size === 0) {
    report(`Expected ESM entry is empty: ${target}`);
    continue;
  }
  try {
    await import(`${pathToFileURL(path).href}?verify=${Date.now()}`);
  } catch (error) {
    report(`Built ESM entry failed to import (${target}): ${error instanceof Error ? error.message : String(error)}`);
  }
}

const tarball = verifyPack ? verifyTarballContents() : undefined;
if (errors.length > 0) {
  for (const error of errors) console.error(`ERROR: ${error}`);
  process.exitCode = 1;
} else {
  const tarballSummary = tarball === undefined
    ? ''
    : `; npm files=${tarball.fileCount}, compressed=${tarball.size}, unpacked=${tarball.unpackedSize}; packed consumer imports=${tarball.consumerEntrypoints}, NodeNext types=${tarball.typecheckedEntrypoints}`;
  console.log(
    `Verified zero-dependency library package: artifacts=${builtFiles.length}; import-free WASM modules=${wasmCount}${tarballSummary}`,
  );
}
