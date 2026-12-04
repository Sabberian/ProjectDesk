'use strict';
// Pure preparation evaluator. No IO, clock, callbacks, launch, approval or acceptance.
// A ready result is consistency of supplied facts, NEVER an execution permit.
const STEPS = Object.freeze(['source', 'build', 'test', 'delivery', 'install']);
const ROLES = Object.freeze(['disk', 'stage', 'temp', 'backup']);
const GUARDS = Object.freeze(['rollback', 'history', 'sandbox', 'consent',
  'serialGate', 'memoryGuard', 'agentLimit', 'reviewAcceptance']);
const str = x => typeof x === 'string' && x.length > 0 && x.trim() === x;
const hash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const nat = x => Number.isSafeInteger(x) && x >= 0;
const pos = x => nat(x) && x > 0;
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const unique = xs => new Set(xs).size === xs.length;
const list = (x, fn) => Array.isArray(x) && x.length > 0 && x.every(fn);
const rel = x => str(x) && !/[\\:<>"|?*\x00-\x1f]/.test(x) &&
  x.split('/').every(p => p && p !== '.' && p !== '..' && !/[. ]$/.test(p) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p));
const pin = x => obj(x) && str(x.id) && hash(x.sha256);
const pins = x => list(x, pin) && unique(x.map(p => p.id));
const plannedPins = x => list(x, p => obj(p) && str(p.id) && (p.sha256 === null || hash(p.sha256))) && unique(x.map(p => p.id));
const executor = x => obj(x) && str(x.id) && str(x.tool) && hash(x.versionHash);
const files = x => list(x, f => obj(f) && rel(f.path) && hash(f.sha256) &&
  nat(f.bytes) && typeof f.binary === 'boolean') &&
  unique(x.map(f => f.path.toLowerCase()));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pinKey = x => x.map(p => [p.id, p.sha256]).sort((a,b) => a[0] < b[0] ? -1 : 1);
const fileKey = x => x.map(f => [f.path, f.sha256, f.bytes, f.binary])
  .sort((a,b) => a[0] < b[0] ? -1 : 1);
// Accept a bounded JSON tree only: reject aliases, hidden fields and accessors.
// Nonfinite numbers reach field validators and are not serialized into receipts.
function data(x, seen = new Set(), depth = 0, budget = {nodes:0,characters:0}) {
  if (++budget.nodes > 100000 || depth > 64) return false;
  if (typeof x === 'string') return (budget.characters+=x.length)<=4*1024*1024;
  if (x === null || ['boolean','number'].includes(typeof x)) return true;
  if (typeof x !== 'object' || seen.has(x)) return false;
  const proto = Object.getPrototypeOf(x);
  if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) return false;
  if (Array.isArray(x) && (x.length>100000-budget.nodes || Object.keys(x).length !== x.length ||
      !Array.from({length:x.length},(_,i)=>Object.hasOwn(x,i)).every(Boolean))) return false;
  seen.add(x);
  const ok = Reflect.ownKeys(x).every(k => {
    const d = Object.getOwnPropertyDescriptor(x,k);
    return typeof k === 'string' && (budget.characters+=k.length)<=4*1024*1024 && 'value' in d &&
      (d.enumerable || Array.isArray(x) && k === 'length') && data(d.value,seen,depth+1,budget);
  });
  return ok;
}
function evaluatePreflight(input) {
  const checks = [], reasons = [], budgets = [];
  const fail = (code, ref) => { reasons.push({code, ref}); };
  const finish = () => ({
    schemaVersion: 2, status: reasons.length ? 'blocked' : 'ready',
    basis: input?.mode === 'synthetic' ? 'synthetic' : 'supplied-plan-and-measurements',
    liveReady: false, executionAllowed: false,
    identity: str(input?.identity) ? input.identity : null, checks, reasons, budgets
  });
  if (!data(input) || !obj(input)) {
    return {schemaVersion:2, status:'blocked', basis:'invalid-input', liveReady:false,
      executionAllowed:false, identity:null, checks:[], budgets:[],
      reasons:[{code:'INVALID_INPUT',ref:'input'}]};
  }
  if (input.schemaVersion !== 2) fail('INVALID_SCHEMA','schemaVersion');
  if (!['synthetic','measured'].includes(input.mode)) fail('INVALID_MODE','mode');
  if (!str(input.identity)) fail('INVALID_IDENTITY','identity');
  const facts = obj(input.facts) ? input.facts : {};
  function fact(ref, valid, planned = false) {
    const f = facts[ref];
    let code;
    if (!obj(f)) code = 'MISSING_FACT';
    else if (f.state === 'unknown') code = 'UNKNOWN_FACT';
    else if (f.state !== (planned ? 'planned' : 'observed')) code = 'INVALID_FACT_STATE';
    else if (f.kind !== (input.mode === 'synthetic' ? 'synthetic' : planned ? 'plan' : 'current')) code = 'NONCURRENT_FACT';
    else if (!str(f.source)) code = 'MISSING_PROVENANCE';
    else if (!str(f.identity) || f.identity !== input.identity) code = 'IDENTITY_MISMATCH';
    else if (!valid(f.value)) code = 'INVALID_FACT_VALUE';
    if (code) {
      fail(code,ref); checks.push({ref,status:'blocked',code}); return undefined;
    }
    const value = JSON.parse(JSON.stringify(f.value));
    checks.push({ref,status:planned ? 'planned' : 'observed',kind:f.kind,source:f.source,identity:f.identity,value});
    return value;
  }
  function yes(ref, code) {
    const v = fact(ref, x => typeof x === 'boolean');
    if (v === false) fail(code,ref);
    return v;
  }
  // Aggregate simultaneous allocations by measured physical volume, not path.
  const volumes = new Map();
  for (const role of ROLES) {
    const b = fact('storage.'+role, x => obj(x) && str(x.path) && str(x.volumeId) &&
      nat(x.freeBytes) && nat(x.requiredBytes) && nat(x.reserveBytes) &&
      typeof x.accessible === 'boolean');
    if (!b) continue;
    if (!b.accessible) fail('PATH_INACCESSIBLE','storage.'+role);
    const total = volumes.get(b.volumeId) || {volumeId:b.volumeId, roles:[],
      freeBytes:b.freeBytes,requiredBytes:0,reserveBytes:0};
    total.roles.push(role);
    total.freeBytes = Math.min(total.freeBytes,b.freeBytes);
    total.requiredBytes += b.requiredBytes;
    total.reserveBytes = Math.max(total.reserveBytes,b.reserveBytes);
    volumes.set(b.volumeId,total);
  }
  for (const b of volumes.values()) {
    b.minimumBytes = b.requiredBytes + b.reserveBytes;
    budgets.push(b);
    if (!nat(b.minimumBytes)) fail('BUDGET_OVERFLOW','storage.'+b.volumeId);
    else if (b.freeBytes < b.minimumBytes) fail('DISK_BUDGET','storage.'+b.volumeId);
  }
  const time = fact('time', x => obj(x) && pos(x.durationMs) && nat(x.overheadMs) &&
    pos(x.timeoutMs) && pos(x.progressGapMs) && pos(x.progressBudgetMs));
  if (time) {
    const minimumMs = time.durationMs + time.overheadMs;
    budgets.push({kind:'time',...time,minimumMs});
    if (!nat(minimumMs)) fail('BUDGET_OVERFLOW','time');
    else if (time.timeoutMs < minimumMs) fail('TIMEOUT_BUDGET','time');
    if (time.progressBudgetMs < time.progressGapMs ||
        time.progressBudgetMs > time.timeoutMs) fail('PROGRESS_BUDGET','time');
  }
  const expectedRelay = fact('relay.expected',hash);
  const actualRelay = fact('relay.actual',hash);
  if (expectedRelay && actualRelay && expectedRelay !== actualRelay)
    fail('RELAY_IDENTITY_MISMATCH','relay.actual');
  yes('relay.ready','RELAY_NOT_READY');
  const scope = fact('scope.paths', x => list(x,rel) &&
    unique(x.map(p => p.toLowerCase())));
  const limits = fact('scope.limits', x => obj(x) &&
    pos(x.maxPaths) && pos(x.maxFiles) && nat(x.maxBytes));
  const expected = fact('manifest.expected',files);
  const actual = fact('manifest.actual',files);
  yes('manifest.physicallyVerified','MANIFEST_NOT_VERIFIED');
  yes('manifest.binaryManifestVerified','BINARY_MANIFEST_NOT_VERIFIED');
  if (scope && limits && scope.length > limits.maxPaths) fail('SCOPE_LIMIT','scope.paths');
  if (actual && limits) {
    const bytes = actual.reduce((n,f) => n+f.bytes,0);
    if (!nat(bytes)) fail('BUDGET_OVERFLOW','manifest.actual');
    else if (actual.length > limits.maxFiles || bytes > limits.maxBytes)
      fail('STAGING_LIMIT','manifest.actual');
  }
  if (scope) for (const [label, entries] of [['expected',expected],['actual',actual]]) {
    if (entries && entries.some(f => !scope.some(p => f.path === p || f.path.startsWith(p+'/'))))
      fail('SCOPE_MISMATCH','manifest.'+label);
  }
  if (expected && actual && !same(fileKey(expected),fileKey(actual)))
    fail('MANIFEST_MISMATCH','manifest.actual');
  const registry = fact('chain.executors', x => Array.isArray(x) &&
    x.every(executor) && unique(x.map(e => e.id)));
  const recipes = fact('chain.buildRecipes', x => Array.isArray(x) &&
    x.every(str) && unique(x));
  const selectedRecipe = fact('chain.selectedRecipe',str);
  if (recipes && recipes.length === 0) fail('NO_BUILD_RECIPES','chain.buildRecipes');
  if (recipes && selectedRecipe && !recipes.includes(selectedRecipe))
    fail('RECIPE_UNAVAILABLE','chain.selectedRecipe');
  const chainStart = fact('chain.inputPins',plannedPins,true);
  const chainEnd = fact('chain.outputPins',plannedPins,true);
  let previous = chainStart;
  for (let i=0;i<STEPS.length;i++) {
    const step = STEPS[i], ref = 'chain.'+step;
    const e = fact(ref+'.executor',executor);
    if (e && registry && !registry.some(r => r.id===e.id &&
        r.tool===e.tool && r.versionHash===e.versionHash))
      fail('EXECUTOR_UNREGISTERED',ref+'.executor');
    yes(ref+'.callableNow','EXECUTOR_NOT_CALLABLE');
    yes(ref+'.authorizedNow','ACTION_NOT_AUTHORIZED');
    yes(ref+'.prerequisitesKnown','PREREQUISITES_UNKNOWN');
    yes(ref+'.isolationVerified','ISOLATION_UNVERIFIED');
    const deps = fact(ref+'.dependsOn',x => Array.isArray(x) && x.every(str));
    if (deps && !same(deps,i ? [STEPS[i-1]] : []))
      fail('DEPENDENCY_MISMATCH',ref+'.dependsOn');
    const incoming = fact(ref+'.inputPins',plannedPins,true), outgoing = fact(ref+'.outputPins',plannedPins,true);
    if (incoming && previous && !same(pinKey(incoming),pinKey(previous)))
      fail('INPUT_PIN_MISMATCH',ref+'.inputPins');
    const resultRef='artifact.'+step+'.outputPins', verifiedRef='artifact.'+step+'.verified';
    if (Object.hasOwn(facts,resultRef) || Object.hasOwn(facts,verifiedRef)) {
      const observed=fact(resultRef,pins);
      yes(verifiedRef,'ARTIFACT_NOT_VERIFIED');
      if (observed && outgoing && (observed.length!==outgoing.length || outgoing.some(expected =>
          !observed.some(actual => actual.id===expected.id && (expected.sha256===null || actual.sha256===expected.sha256)))))
        fail('ARTIFACT_PLAN_MISMATCH',resultRef);
    } else checks.push({ref:resultRef,status:'not-produced'});
    previous = outgoing;
  }
  if (previous && chainEnd && !same(pinKey(previous),pinKey(chainEnd)))
    fail('OUTPUT_PIN_MISMATCH','chain.outputPins');
  for (const guard of GUARDS) yes('guards.'+guard,'GUARD_UNVERIFIED');
  return finish();
}
module.exports = {evaluatePreflight, STEPS, ROLES, GUARDS};
