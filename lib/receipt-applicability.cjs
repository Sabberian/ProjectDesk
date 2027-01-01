'use strict';
const { createHash } = require('node:crypto');

const { isPromise } = require('node:util/types');
const supported = x => x.format === 'project-desk-runner-receipt' && x.version === 2;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const uuid = x => typeof x === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const name = x => typeof x === 'string' && x.length > 0 && x.trim() === x;
const record = x => x !== null && typeof x === 'object' &&
  [null, Object.prototype].includes(Object.getPrototypeOf(x));
const exact = (x, fields) => record(x) && Object.keys(x).length === fields.length &&
  fields.every(key => Object.hasOwn(x, key));
const pins = x => record(x) && Object.keys(x).length > 0 &&
  Object.entries(x).every(([key, value]) => name(key) && sha(value));

function runner(r, id) {
  return record(r) && uuid(id) && r.id === id && uuid(r.jobId) &&
    supported(r) &&
    name(r.projectId) && name(r.recipeId) && r.exitCode === 0 &&
    [r.recipeHash, r.sourceHash, r.environment, r.logHash].every(sha) &&
    (r.artifacts === null || (record(r.artifacts) &&
      name(r.artifacts.path) && sha(r.artifacts.manifestHash)));
}

function contract(x) {
  return exact(x, ['schema', 'format', 'version', 'core', 'engine', 'tools',
    'scope', 'stage', 'mode', 'inputs', 'index', 'item', 'multiplier', 'projection']) &&
    x.schema === 1 && supported(x) &&
    sha(x.core) && sha(x.engine) && pins(x.tools) && name(x.scope) && name(x.stage) &&
    ['read', 'write'].includes(x.mode) && pins(x.inputs) &&
    (x.index === null || sha(x.index)) &&
    (x.projection === null || (sha(x.projection) && sha(x.index))) &&
    ((x.item === null && x.multiplier === null) ||
      (name(x.item) && Number.isFinite(x.multiplier) && x.multiplier > 0 &&
        sha(x.index) && Object.hasOwn(x.inputs, x.item)));
}

function history(reason) {
  return { status: 'history', reasons: [reason], next: 'establish-evidence' };
}

// Internal synchronous adapter only. Both observations are supplied by the
// trusted host. The only request parameter is a receipt id.
function assess(id, verify) {
  if (!uuid(id) || typeof verify !== 'function') return history('unverified');
  try {
    const observation = verify(id);
    if (isPromise(observation)) {
      // The adapter must be synchronous. Consume late failures without using its result.
      observation.catch(() => {});
      return history('async-verifier');
    }
    const { receipt: r, proof, current: c } = observation;
    if (!runner(r, id)) return history('invalid-receipt');
    if (!record(proof) || proof.receiptHash !== digest(r)) return history('unbound-proof');
    if (!record(c) || c.projectId !== r.projectId || !name(c.recipeId) ||
        ![c.recipeHash, c.sourceHash, c.environment].every(sha)) return history('unknown-target');

    const a = proof.contract, b = c.contract;
    if (!contract(a) || !contract(b) || a.format !== r.format || a.version !== r.version)
      return history('unknown-contract');

    if (a.mode === 'read' && Object.hasOwn(proof, 'saved')) return history('unexpected-write');
    const reasons = [];
    for (const key of ['recipeId', 'recipeHash', 'sourceHash', 'environment'])
      if (r[key] !== c[key]) reasons.push(key);
    for (const key of ['core', 'engine', 'scope', 'stage',
      'mode', 'item', 'multiplier', 'projection'])
      if (a[key] !== b[key]) reasons.push(key);
    for (const group of ['tools', 'inputs']) {
      const keys = new Set([...Object.keys(a[group]), ...Object.keys(b[group])]);
      for (const key of [...keys].sort()) {
        if (!Object.hasOwn(a[group], key) || !Object.hasOwn(b[group], key) ||
            a[group][key] !== b[group][key]) reasons.push(group + '.' + key);
      }
    }
    // A non-null projection identifies an independently proven, exhaustive
    // dependency selection for this stage, never the runner closure flag.
    const indexChanged = a.index !== b.index;
    if (indexChanged && (!a.projection || a.projection !== b.projection)) reasons.push('index');

    const result = { receiptId: id, scope: b.scope, stage: b.stage, reasons, indexChanged };
    if (a.mode === 'write' || b.mode === 'write') {
      // No outcome ever schedules a write. Retain the old checkpoint only
      // as evidence of its original operation, even when the target changed.
      const saved = proof.saved;
      if (a.mode !== 'write' || !exact(saved, ['snapshot', 'state', 'control', 'failure']) ||
          !sha(saved.snapshot) || !sha(saved.state) ||
          !((saved.control === 'passed' && saved.failure === null) ||
            (saved.control === 'failed' && name(saved.failure)))) return history('unknown-write');
      result.saved = { ...saved, scope: a.scope, stage: a.stage };
      if (saved.state !== c.state) reasons.push('state');
      if (saved.control === 'failed') reasons.push('control');
      result.next = reasons.some(key => key !== 'control') ? 'reconcile-state' :
        reasons.length ? 'check-snapshot' : 'none';
    } else {
      result.next = reasons.length ? 'check-stage' : 'none';
    }
    return { ...result, status: reasons.length ? 'recheck' : 'applicable' };
  } catch {
    return history('verification-failed');
  }
}

module.exports = { assess };
