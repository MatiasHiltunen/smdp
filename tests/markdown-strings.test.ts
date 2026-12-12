import assert from 'node:assert/strict';
import test from 'node:test';
import { u8 } from '../src/parser/index.ts';
import { encodeDestination, markdownUrl } from '../src/parser/markdown-strings.ts';

test('only the single bracket pair around an authority host is URL syntax', () => {
  const cases = [
    ['https://[::1]', 'https://[::1]'],
    ['https://[::1]?q=[x]@other#f[y]', 'https://[::1]?q=%5Bx%5D@other#f%5By%5D'],
    ['https://[::1]#user@[x]', 'https://[::1]#user@%5Bx%5D'],
    ['//[::ffff:192.0.2.1]:8080/a[b]', '//[::ffff:192.0.2.1]:8080/a%5Bb%5D'],
    ['HTTPS://user[x]:pass[y]@[2001:DB8::0001]:443/a[b]',
      'HTTPS://user%5Bx%5D:pass%5By%5D@[2001:DB8::0001]:443/a%5Bb%5D'],
    ['custom+v1.0://[::1]/[x]', 'custom+v1.0://[::1]/%5Bx%5D'],
    ['https://[::1]@example.com/[::2]', 'https://%5B::1%5D@example.com/%5B::2%5D'],
    ['https://u[x]@example.com/?q=[::1]', 'https://u%5Bx%5D@example.com/?q=%5B::1%5D'],
    ['/path//[::1]', '/path//%5B::1%5D'],
    ['[::1]', '%5B::1%5D'],
    ['https://[::1/path[x]', 'https://%5B::1/path%5Bx%5D'],
    ['https://[[::1]]/[x]', 'https://%5B%5B::1%5D%5D/%5Bx%5D'],
    ['https://[::1]suffix/[x]', 'https://%5B::1%5Dsuffix/%5Bx%5D'],
  ];
  for (const [source, expected] of cases) assert.equal(encodeDestination(source), expected, source);
});

test('existing percent escapes and unrelated URL spelling survive bracket encoding', () => {
  const source = 'https://EXAMPLE.com:443/a/../%5b[x]%5D?q=%25%2f%20[y]&bad=%zz#z[]';
  const expected = 'https://EXAMPLE.com:443/a/../%5b%5Bx%5D%5D?q=%25%2f%20%5By%5D&bad=%zz#z%5B%5D';
  assert.equal(encodeDestination(source), expected);
  assert.equal(encodeDestination(expected), expected, 'encoding must remain idempotent');
});

test('TAB, CR and LF are removed before identifying host delimiters or exposing a scheme', () => {
  assert.equal(encodeDestination('ht\ttps:\r/\n/user[x]@[20\t01:db8::1]:80\r80/[y]'),
    'https://user%5Bx%5D@[2001:db8::1]:8080/%5By%5D');
  assert.equal(encodeDestination('java\tsc\rri\npt:alert([1])'), 'javascript:alert(%5B1%5D)');
  assert.equal(encodeDestination('//\t[::1]\r/[x]\n'), '//[::1]/%5Bx%5D');
});

test('Markdown URL decoding preserves offset UTF-8 views, escapes and entity-created IPv6 brackets', () => {
  const content = u8('https://&#91;::1&#93;/café\\[x\\]?q=&#91;🚀&#93;&amp;p=%5b');
  const slab = new Uint8Array(content.length + 13).fill(0xff);
  slab.set(content, 7);
  const view = slab.subarray(7, 7 + content.length);
  assert.equal(markdownUrl(view, 0, view.length),
    'https://[::1]/caf%C3%A9%5Bx%5D?q=%5B%F0%9F%9A%80%5D&p=%5b');
  assert.equal(markdownUrl(slab, 7, 7 + content.length), markdownUrl(view, 0, view.length));
});
