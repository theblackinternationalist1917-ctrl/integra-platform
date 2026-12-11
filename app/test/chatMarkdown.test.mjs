import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownTree, citeToken, closeDangling } from '../src/renderer/js/chatMarkdown.js';

const plain = (nodes) => nodes.map((n) => ('text' in n ? n.text : 'cite' in n ? `[${n.cite}]` : n.tag === 'br' ? '\n'
  : `<${n.tag}>${plain(n.children || [])}</${n.tag}>`)).join('');

test('bold, italics, code and headings are drawn, not shown as marks', () => {
  assert.equal(plain(markdownTree('## Plan\nSome **bold**, *italic* and `code`.')),
    '<h2>Plan</h2><p>Some <strong>bold</strong>, <em>italic</em> and <code>code</code>.</p>');
});

test('lists, quotes, tables and code blocks keep their shape; single newlines are breaks', () => {
  assert.equal(plain(markdownTree('1. one\n2. **two**\n\n- [x] done\n\n> a\n> b')),
    '<ol><li><p>one</p></li><li><p><strong>two</strong></p></li></ol><ul><li><span>done</span></li></ul><blockquote><p>a\nb</p></blockquote>');
  assert.equal(plain(markdownTree('| a | b |\n|---|---|\n| 1 | **2** |')),
    '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td><strong>2</strong></td></tr></table>');
  assert.equal(plain(markdownTree('```js\nx = **1**\ny\n```')), '<pre><code>x = **1**\ny</code></pre>');
});

test('citations ride through the parse to where they were written', () => {
  assert.equal(plain(markdownTree(`Meets **Thursday**${citeToken(0)}. In the annex${citeToken(1)}${citeToken(2)}.`)),
    '<p>Meets <strong>Thursday</strong>[0]. In the annex[1][2].</p>');
});

test('only web and mail links become links; HTML stays text', () => {
  const tree = markdownTree('[x](javascript:alert(1)) [y](https://a.example) <b>z</b> www.b.example');
  const links = [];
  const walk = (ns) => ns.forEach((n) => { if (n.tag === 'a') links.push(n.attrs.href); walk(n.children || []); });
  walk(tree);
  assert.deepEqual(links, ['https://a.example', 'https://www.b.example']);
  assert.match(plain(tree), /<b>z<\/b>/, 'the tag is shown as written, as text');
  assert.doesNotMatch(plain(tree), /javascript/);
});

test('a streaming draft fades only its newest piece, and shows unfinished bold as bold', () => {
  const text = closeDangling('Hello **wor');
  assert.equal(text, 'Hello **wor**');
  const tree = markdownTree(text, { fade: [{ from: 6, to: 11, delay: -120 }] });
  assert.deepEqual(tree[0].children, [{ text: 'Hello ' }, { tag: 'strong', children: [{ text: 'wor', delay: -120 }] }]);
  assert.equal(closeDangling('Use `npm t'), 'Use `npm t`');
  assert.equal(closeDangling('Done **'), 'Done **', 'a lone opening mark is left for the next words');
  assert.equal(closeDangling('```\ncode **'), '```\ncode **', 'fenced code is the parser’s');
});

test('citations beside bare source URLs never become part of the destination', () => {
  const url = 'https://developers.openai.com/api/docs';
  for (const text of [url + citeToken(0), `| Source |\n|---|\n| ${url}${citeToken(0)} |`]) {
    const anchors = [], cites = [];
    const walk = nodes => { for (const node of nodes) {
      if (node.tag === 'a') anchors.push(node);
      if ('cite' in node) cites.push(node.cite);
      if (node.children) walk(node.children);
    } };
    walk(markdownTree(text));
    assert.deepEqual(anchors.map(a => a.attrs.href), [url]);
    assert.deepEqual(cites, [0]);
    assert.ok(!JSON.stringify(anchors).includes('"cite"'), 'citation is outside the link');
  }
});
