'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EXACT_PATHS, relativePath, allowedPath, exactPaths, canonicalBase } = require('../lib/readonly-source-paths.cjs');

test('only the approved five exact files; caller cannot mutate policy', () => {
  assert.equal(EXACT_PATHS.length, 5);
  for (const p of EXACT_PATHS) assert.equal(allowedPath(p), p);
  const copy = exactPaths([...EXACT_PATHS].reverse());
  assert.deepEqual(copy, EXACT_PATHS);
  copy.pop();
  assert.equal(EXACT_PATHS.length, 5);
  assert.throws(() => EXACT_PATHS.push('cache.json'), TypeError);
});

test('reject broader, missing, duplicate and extra grants', () => {
  for (const list of [[], EXACT_PATHS.slice(1), [...EXACT_PATHS, 'cache.json'],
    [...EXACT_PATHS.slice(0, 4), EXACT_PATHS[0]], 'work', null]) {
    assert.throws(() => exactPaths(list));
  }
  for (const p of ['work', 'outputs/quantsmith-sandbox/monthly-demo',
    'work/cache.json', 'outputs/quantsmith-sandbox/monthly-demo/health.json.bak',
    'outputs/quantsmith-sandbox/monthly-demo/secret.json', 'work/MOEX_ARCHIVE.py',
    'Work/moex_archive.py', 'work/moex_archive.py/child']) {
    assert.throws(() => allowedPath(p), { code: 'ACCESS_DENIED' }, p);
  }
});

test('reject traversal, absolute, drive-relative, UNC, device and ADS spellings', () => {
  for (const p of ['../work/moex_archive.py', 'work/../work/moex_archive.py',
    '/work/moex_archive.py', 'C:/work/moex_archive.py', 'C:work/moex_archive.py',
    '//server/share/work/moex_archive.py', '\\\\server\\share\\file',
    '\\\\?\\C:\\work\\file', '\\\\.\\C:\\file', 'work/moex_archive.py:stream',
    'work\\moex_archive.py', 'work//moex_archive.py', './work/moex_archive.py',
    'work/./moex_archive.py', 'work/moex_archive.py/', 'work/']) {
    assert.throws(() => relativePath(p), { code: 'UNSAFE_PATH' }, p);
  }
});

test('reject aliases, controls, encodings, wildcards, trailing dots/spaces and devices', () => {
  for (const p of ['work/%2e%2e/file', 'work/MOEX_A~1.PY', 'work/file.',
    'work/file ', 'work/con', 'work/CON.json', 'work/aux.txt', 'work/nul',
    'work/COM1.py', 'work/com¹.txt', 'work/LPT²', 'work/lpt9.ext',
    'work/clock$', 'work/CONIN$', 'work/conout$.txt', 'work/*.py',
    'work/a?b', 'work/a|b', 'work/a"b', 'work/a<b', 'work/a>b',
    'work/a\u0000b', 'work/a\nb', 'work/a\u007fb', 'work/a\u0085b',
    'work/e\u0301.py']) {
    assert.throws(() => relativePath(p), { code: 'UNSAFE_PATH' }, JSON.stringify(p));
  }
});

test('lexical validity never implies allowlist membership or native safety', () => {
  assert.equal(relativePath('other/file.txt'), 'other/file.txt');
  assert.throws(() => allowedPath('other/file.txt'), { code: 'ACCESS_DENIED' });
  assert.throws(() => allowedPath('work/mоex_archive.py'), { code: 'ACCESS_DENIED' }); // Cyrillic о
  assert.equal(relativePath('x'.repeat(1024)).length, 1024);
  for (const value of ['', 'x'.repeat(1025), null, 1, {}, ['work/moex_archive.py']]) {
    assert.throws(() => relativePath(value), { code: 'INVALID_ARGUMENT' });
  }
});

test('base accepts one canonical absolute spelling only; no OS safety claim', () => {
  assert.equal(canonicalBase('C:/fixture/source'), 'C:/fixture/source');
  for (const base of ['c:/fixture/source', 'C:fixture/source', 'C:/',
    'C:\\fixture\\source', 'C:/fixture/source/', 'C:/fixture//source',
    'C:/fixture/../source', 'C:/fixture/CON', 'C:/fixture/source.',
    'C:/fixture/SOURC~1', 'C:/fixture/source:ads', '//server/source',
    '\\\\?\\C:\\fixture\\source', '/fixture/source', 'C:/fixture/%73ource']) {
    assert.throws(() => canonicalBase(base), { code: 'UNSAFE_PATH' }, base);
  }
});
