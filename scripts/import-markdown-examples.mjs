// Import upstream test data only. Ordinary test runs read the checked-in JSON.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const directory = new URL('../tests/fixtures/markdown/', import.meta.url);
const [commonmarkFile, gfmFile] = process.argv.slice(2);
if (!commonmarkFile || !gfmFile) {
  throw new Error('Supply CommonMark 0.31.2 spec.json and the published GFM 0.29-gfm HTML file');
}

function pinnedFile(file, digest) {
  const bytes = readFileSync(file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, file);
  return bytes.toString('utf8');
}

function writeExamples(name, examples, expectedCount) {
  assert.equal(examples.length, expectedCount);
  for (const [index, example] of examples.entries()) {
    assert.equal(example.example, index + 1);
    assert.ok(example.section && typeof example.markdown === 'string' && typeof example.html === 'string');
  }
  mkdirSync(directory, { recursive: true });
  writeFileSync(new URL(name + '.json', directory), '[\n' + examples.map(ex => JSON.stringify(ex)).join(',\n') + '\n]\n');
}

const commonmark = JSON.parse(pinnedFile(commonmarkFile, 'd431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20'));
writeExamples('commonmark', commonmark.map(({ example, section, markdown, html }) => ({ example, section, markdown, html })), 652);

// The GFM site publishes its examples as two escaped columns. Strip only
// generator markup, undo one layer of HTML encoding, and restore visible tabs.
const gfm = pinnedFile(gfmFile, 'b153d814fdfc8624bb6da7449162c1cd707a637f7d1c1b636eb44b9cf63fa220');
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" };
function readColumn(value) {
  const text = value.replaceAll('<span class="space"> </span>', ' ');
  assert.doesNotMatch(text, /<[^>]+>/);
  return text.replaceAll('→', '\t').replace(/&(amp|lt|gt|quot|#39|#x27);/g, (_, key) => entities[key]);
}
const examples = [];
let section = '';
for (const match of gfm.matchAll(/<h[12] id="[^"]+"[^>]*>\s*(?:<a [^>]+><\/a>)?<span class="number">[^<]*<\/span>([\s\S]*?)<\/h[12]>|<div class="example" id="example-(\d+)">[\s\S]*?<code class="language-markdown">([\s\S]*?)<\/code><\/pre>[\s\S]*?<code class="language-html">([\s\S]*?)<\/code><\/pre>/g)) {
  if (match[1]) section = match[1].trim();
  else examples.push({ example: Number(match[2]), section, markdown: readColumn(match[3]), html: readColumn(match[4]) });
}
writeExamples('gfm', examples, 677);
