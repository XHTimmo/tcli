import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderMarkdown } from '../src/markdown.ts';

test('Markdown renders headings, nested lists, tables and fenced code', () => {
  const html = renderMarkdown('# 标题\n\n- a\n  - b\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\n1 < 2\n```');
  assert.match(html, /<h1>标题<\/h1>/);
  assert.equal(html.match(/<ul>/g).length, 2);
  assert.match(html, /<td>2<\/td>/);
  assert.match(html, /<code class="language-js">1 &lt; 2/);
});

test('Markdown keeps HTML inert and only offers explicit web links', () => {
  const html = renderMarkdown('<script>alert(1)</script>\n\n![<img src=x>](https://example.org/a) [bad](javascript:alert(1)) [file](../a) [ok](https://example.org/)');
  assert.doesNotMatch(html, /<script|<img|href=/i);
  assert.equal(html.match(/data-url=/g).length, 1);
  assert.match(html, /data-url="https:\/\/example.org\/"/);
});
