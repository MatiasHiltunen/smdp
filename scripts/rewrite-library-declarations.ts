import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const declarationsRoot = resolve(root, 'lib-dist/types');

function walkDeclarations(directory: string): string[] {
  if (!existsSync(directory)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkDeclarations(path));
    else if (entry.isFile() && entry.name.endsWith('.d.ts')) files.push(path);
  }
  return files;
}

function isWithinDeclarations(path: string): boolean {
  const pathFromRoot = relative(declarationsRoot, path);
  return pathFromRoot === '' || (pathFromRoot !== '..' && !pathFromRoot.startsWith(`..${sep}`));
}

function declarationTarget(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base, `${base}.d.ts`, join(base, 'index.d.ts')];
  if (specifier.endsWith('.js')) candidates.unshift(`${base.slice(0, -3)}.d.ts`);
  if (specifier.endsWith('.mjs')) candidates.unshift(`${base.slice(0, -4)}.d.mts`);
  if (specifier.endsWith('.cjs')) candidates.unshift(`${base.slice(0, -4)}.d.cts`);
  return candidates.find(
    (candidate) =>
      isWithinDeclarations(candidate) &&
      existsSync(candidate) &&
      statSync(candidate).isFile(),
  );
}

function runtimeDeclarationSpecifier(fromFile: string, specifier: string): string {
  const target = declarationTarget(fromFile, specifier);
  if (!target) {
    throw new Error(
      `Cannot resolve declaration import ${JSON.stringify(specifier)} from ${relative(root, fromFile)}`,
    );
  }
  let rewritten = relative(dirname(fromFile), target).replaceAll('\\', '/');
  if (!rewritten.startsWith('.')) rewritten = `./${rewritten}`;
  if (rewritten.endsWith('.d.ts')) rewritten = `${rewritten.slice(0, -5)}.js`;
  else if (rewritten.endsWith('.d.mts')) rewritten = `${rewritten.slice(0, -6)}.mjs`;
  else if (rewritten.endsWith('.d.cts')) rewritten = `${rewritten.slice(0, -6)}.cjs`;
  else throw new Error(`Unsupported declaration target: ${relative(root, target)}`);
  return rewritten;
}

function isModuleSpecifierLiteral(node: ts.StringLiteral): boolean {
  const parent = node.parent;
  if (
    (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
    parent.moduleSpecifier === node
  ) {
    return true;
  }
  if (ts.isExternalModuleReference(parent) && parent.expression === node) return true;
  return (
    ts.isLiteralTypeNode(parent) &&
    parent.literal === node &&
    ts.isImportTypeNode(parent.parent)
  );
}

const declarationFiles = walkDeclarations(declarationsRoot);
if (declarationFiles.length === 0) {
  throw new Error('No declarations found; run TypeScript declaration emit first');
}

let replacementCount = 0;
for (const file of declarationFiles) {
  const source = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) &&
      isModuleSpecifierLiteral(node) &&
      (node.text.startsWith('./') || node.text.startsWith('../'))
    ) {
      const rewritten = runtimeDeclarationSpecifier(file, node.text);
      if (rewritten !== node.text) {
        replacements.push({
          start: node.getStart(sourceFile),
          end: node.getEnd(),
          text: JSON.stringify(rewritten),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  if (replacements.length === 0) continue;
  replacements.sort((a, b) => b.start - a.start);
  let rewrittenSource = source;
  for (const replacement of replacements) {
    rewrittenSource =
      rewrittenSource.slice(0, replacement.start) +
      replacement.text +
      rewrittenSource.slice(replacement.end);
  }
  writeFileSync(file, rewrittenSource);
  replacementCount += replacements.length;
}

console.log(
  `Normalized NodeNext declaration specifiers: files=${declarationFiles.length}, replacements=${replacementCount}`,
);
