import { parseArgs } from 'node:util';
import { evaluate, diagnostic, known, knownFailures, suites } from '../tests/conformance/suite.ts';
const { values } = parseArgs({ options: {
  suite: { type: 'string' }, section: { type: 'string' }, example: { type: 'string' },
  strict: { type: 'boolean' }, json: { type: 'boolean' }, verbose: { type: 'boolean' },
  renderer: { type: 'string', default: 'html' },
} });
if (values.suite && !suites.some(s => s === values.suite)) throw new Error('Choose commonmark or gfm');
const renderer = values.renderer;
if (renderer !== 'html' && renderer !== 'canvas' && renderer !== 'pdf') throw new Error('Choose html, canvas or pdf');
const baseline = knownFailures(renderer);
let total = 0, passed = 0, changed = 0;
const counts = new Map<string, { passed: number; total: number }>();
const details = [];
for await (const r of evaluate((s, ex) => (!values.suite || s === values.suite) &&
  (!values.section || ex.section.toLowerCase().includes(values.section.toLowerCase())) &&
  (!values.example || ex.example === Number(values.example)), renderer)) {
  const key = r.suite + ' / ' + r.section;
  const count = counts.get(key) ?? { passed: 0, total: 0 };
  count.total++; total++;
  if (r.ok) { count.passed++; passed++; }
  counts.set(key, count);
  const unexpected = r.ok === known(baseline, r);
  if (unexpected) changed++;
  if (values.json) details.push({ ...r, unexpected });
  else if (values.example || (!r.ok && values.verbose) || unexpected)
    console.log((r.ok ? 'PASS ' : 'FAIL ') + diagnostic(r));
}
if (!total) throw new Error('No matching spec examples');
if (values.json) console.log(JSON.stringify({ total, passed, changed, results: details }));
else {
  for (const [section, c] of counts) console.log(`${c.passed}/${c.total}\t${section}`);
  console.log(`Matched ${passed}/${total}; ${total - passed} mismatches; ${changed} baseline changes.`);
}
if (changed || (values.strict && passed !== total)) process.exitCode = 1;
