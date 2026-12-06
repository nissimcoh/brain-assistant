import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isolateNumbers } from '../web/text.js';

test('numbers that belong together stay left-to-right in a Hebrew line', () => {
  const ltr = (s: string) => `<bdi dir="ltr">${s}</bdi>`;
  assert.equal(isolateNumbers('מחר 10°–18°, בלי גשם'), `מחר ${ltr('10°–18°')}, בלי גשם`);
  assert.equal(isolateNumbers('<strong>09:00–09:30</strong> ישיבה'), `<strong>${ltr('09:00–09:30')}</strong> ישיבה`);
  assert.equal(isolateNumbers('גשם (70%–85%)'), `גשם (${ltr('70%–85%')})`);
  assert.equal(isolateNumbers('בין ₪3.20 - ₪3.40'), `בין ${ltr('₪3.20 - ₪3.40')}`);
  assert.equal(isolateNumbers('לעומר 050-1234567'), `לעומר ${ltr('050-1234567')}`);
  // Alone, or part of a word or an attribute: left as is.
  assert.equal(isolateNumbers('היום 18° ו־30%'), 'היום 18° ו־30%');
  assert.equal(isolateNumbers('<a href="/x/2026-12">abc2-3</a>'), '<a href="/x/2026-12">abc2-3</a>');
});

// The service worker serves the app from its cache: a changed app file reaches the phone only with a new CACHE name.
test('the app shell can only change together with the service worker cache name', () => {
  const sw = readFileSync('web/sw.js', 'utf8');
  const cache = sw.match(/const CACHE = '([^']+)'/)![1];
  const files = JSON.parse(sw.match(/const SHELL = (\[[^\]]+\])/)![1].replace(/'/g, '"')) as string[];
  const hash = createHash('sha256');
  for (const f of files) hash.update(readFileSync(`web${f}`));
  const now = `${cache} ${hash.digest('hex').slice(0, 16)}`;
  assert.equal(now, 'brain-shell-v50 a419fd9ab65cc144', 'The app changed: raise CACHE in web/sw.js, then put the new line here.');
});
