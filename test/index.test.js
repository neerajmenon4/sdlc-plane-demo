import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('page has a title', () => {
  assert.match(html, /<title>[^<]+<\/title>/);
});

test('page has a heading', () => {
  assert.match(html, /<h1>[^<]+<\/h1>/);
});
