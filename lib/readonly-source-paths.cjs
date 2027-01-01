'use strict';

// Lexical policy only. These functions do NOT open files or establish Windows
// containment, volume type, reparse safety, hardlink safety or stable snapshots.
// P2 must independently validate every component using retained native handles.
const EXACT_PATHS = Object.freeze([
  'outputs/quantsmith-sandbox/monthly-demo/health.json',
  'outputs/quantsmith-sandbox/monthly-demo/portfolio.json',
  'work/moex_monthly_demo.py',
  'work/moex_archive.py',
  'work/moex_cash_rates.py',
]);
function fail(code) { throw Object.assign(new Error(code), { code }); }
function component(value) {
  if (!value || value === '.' || value === '..' || /[. ]$/.test(value) ||
      /[\\/:<>\"|?*%~\x00-\x1f\x7f-\x9f]/.test(value) ||
      /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(value) ||
      value !== value.normalize('NFC')) fail('UNSAFE_PATH');
}
function relativePath(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 1024) fail('INVALID_ARGUMENT');
  for (const part of value.split('/')) component(part);
  return value; // Never decode, case-fold, trim, resolve or normalize an alias.
}
function allowedPath(value) {
  relativePath(value);
  if (!EXACT_PATHS.includes(value)) fail('ACCESS_DENIED');
  return value;
}
function exactPaths(value) {
  if (!Array.isArray(value) || value.length !== EXACT_PATHS.length) fail('INVALID_ARGUMENT');
  for (const entry of value) allowedPath(entry);
  if (new Set(value).size !== EXACT_PATHS.length) fail('INVALID_ARGUMENT');
  return [...EXACT_PATHS]; // Stable set order, NOT a directory or prefix grant.
}
function canonicalBase(value) {
  // Native verification must return this same spelling and a volume/root ID.
  // The host may translate UI separators BEFORE constructing its trusted request.
  if (typeof value !== 'string' || value.length > 1024 || !/^[A-Z]:\/[^/]/.test(value)) fail('UNSAFE_PATH');
  for (const part of value.slice(3).split('/')) component(part);
  return value;
}
module.exports = { EXACT_PATHS, relativePath, allowedPath, exactPaths, canonicalBase, fail };
