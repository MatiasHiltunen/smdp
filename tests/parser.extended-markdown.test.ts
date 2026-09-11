import assert from "node:assert/strict";
import test from "node:test";

import { blocks } from "../src/parser/block-parser.ts";
import { MDParser, u8 } from "../src/parser/index.ts";

async function render(markdown: string): Promise<string> {
  return new MDParser().parse(u8(markdown));
}

test("renders single-line Setext headings and trims ATX closing hashes", async () => {
  const html = await render(`Document title
==============

Section title
-------------

# ATX title ###

######`);

  assert.equal(
    html.trim(),
    `<h1>Document title</h1>
<h2>Section title</h2>
<h1>ATX title</h1>
<h6></h6>`,
  );
});

test("backslash escapes keep punctuation literal", async () => {
  const html = await render(
    String.raw`\*literal asterisks\* and \[literal brackets\] and \# literal hash`,
  );

  assert.equal(
    html.trim(),
    `<p>*literal asterisks* and [literal brackets] and # literal hash</p>`,
  );
});

test("angle URI and email autolinks render safe links", async () => {
  const html = await render(
    `Visit <https://example.com/docs?q=one&lang=en> or <person+tag@example.com>.`,
  );

  assert.equal(
    html.trim(),
    `<p>Visit <a href="https://example.com/docs?q=one&amp;lang=en">https://example.com/docs?q=one&amp;lang=en</a> or <a href="mailto:person+tag@example.com">person+tag@example.com</a>.</p>`,
  );
});

test("angle email forms follow the CommonMark address grammar", async () => {
  const html = await render(
    `<person..tag@example> and <person@-example.com>`,
  );

  assert.equal(
    html.trim(),
    `<p><a href="mailto:person..tag@example">person..tag@example</a> and &lt;person@-example.com&gt;</p>`,
  );
});

test("ordered lists accept a closing parenthesis and preserve start numbers", async () => {
  const html = await render(`3) Third
4) Fourth

0. Zero`);

  assert.equal(
    html.trim(),
    `<ol start="3">
<li>Third
</li>
<li>Fourth
</li>
</ol>
<ol start="0">
<li>Zero
</li>
</ol>`,
  );
});

test("underscore runs and spaced markers render thematic breaks", async () => {
  const html = await render(`___\n\n_ _ _\n\n* * *`);

  assert.equal(html.trim(), `<hr>\n<hr>\n<hr>`);
});

test("two spaces and a trailing backslash create hard paragraph breaks", async () => {
  const markdown = [
    "First line  ",
    "Second line\\",
    "Third line",
    "soft continuation",
  ].join("\n");
  const html = await render(markdown);
  const paragraphEvents = Array.from(blocks(u8(markdown))).filter(
    (event) => event.type === "paraLine",
  );

  assert.equal(
    html.trim(),
    `<p>First line<br>
Second line<br>
Third line
soft continuation</p>`,
  );
  assert.deepEqual(
    paragraphEvents.map((event) => event.hardBreak === true),
    [true, true, false, false],
  );
});

test("task list markers become semantic markerless items", async () => {
  const html = await render(`- [ ] Open
1) [X]\tDone`);

  assert.match(html, /<li class="task-list-item"><input class="task-list-item-checkbox" type="checkbox" disabled> Open/);
  assert.match(html, /<li class="task-list-item"><input class="task-list-item-checkbox" type="checkbox" disabled checked> Done/);
});
