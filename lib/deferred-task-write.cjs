'use strict';

const { createHash } = require('node:crypto');

function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$/.test(value))
    throw new TypeError('Invalid deferred identity');
  return value;
}

// Only the host supplies scope, including the installation-specific project binding.
function scopeOf({ binding, projectId, actor, principal, grant }) {
  return { binding: id(binding), projectId: id(projectId), actor: id(actor),
    principal: id(principal), grant: id(grant) };
}

function normalize(scope, request) {
  const { key, taskId, revision, kind, text } = request;
  if (!Number.isSafeInteger(revision) || revision < 1 ||
      !['comment', 'result'].includes(kind) || typeof text !== 'string' || !text.trim())
    throw new TypeError('Invalid deferred write');
  // A result is a project-relative reference. The host must also resolve and
  // authorize the actual target inside the project at commit time.
  if (kind === 'result' && (!text.startsWith('files/') ||
      text.split('/').some(part => !part || /[. ]$|[\\:<>"|?*\x00-\x1f]/.test(part) ||
        /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))))
    throw new TypeError('Invalid result path');
  return Object.freeze({ ...scopeOf(scope), key: id(key), taskId: id(taskId),
    revision, kind, text });
}

function digest(intent) {
  return createHash('sha256').update(JSON.stringify(intent)).digest('hex');
}

function validate(row, key) {
  const intent = normalize(row.intent, row.intent);
  if (row.version !== 1 || intent.key !== key || digest(intent) !== row.digest ||
      !['queued', 'uncertain', 'conflict', 'delivered'].includes(row.status))
    throw new Error('Invalid deferred record');
  return intent;
}

// exclusive holds a crash-released cross-process key lock through the callback.
// get returns null only for a missing key. Each put is independently durable,
// even when a later operation throws. Never wrap the whole callback in rollback.
function deferredTaskWrite({ journal, target }) {
  async function enqueue(scope, request) {
    const intent = normalize(scope, request);
    const hash = digest(intent);
    if (await target.allowed(intent) !== true) return { status: 'denied' };
    return journal.exclusive(intent.key, async slot => {
      const row = await slot.get();
      if (row !== null) {
        validate(row, intent.key);
        if (row.digest !== hash) return { status: 'key-conflict' };
        return { status: row.status, duplicate: true };
      }
      await slot.put({ version: 1, intent, digest: hash, status: 'queued' });
      return { status: 'queued' };
    });
  }

  async function deliver(scope, key) {
    const current = scopeOf(scope);
    return journal.exclusive(id(key), async slot => {
      const row = await slot.get();
      if (row === null) return { status: 'missing' };
      const intent = validate(row, key);
      if (Object.keys(current).some(k => current[k] !== intent[k]) ||
          await target.allowed(intent) !== true) return { status: 'denied' };

      const view = status => ({ key, status, intent });
      async function save(status) {
        await slot.put({ version: 1, intent, digest: row.digest, status });
        return view(status);
      }
      if (row.status === 'delivered' || row.status === 'conflict') return view(row.status);

      // Evidence precedes revision checks: our own write advances the revision.
      const evidence = await target.inspect(intent, row.digest);
      if (evidence?.status === 'blocked') return view('blocked');
      if (evidence?.status === 'denied') return { status: 'denied' };
      if (evidence?.status === 'applied') {
        if (evidence.key !== key || evidence.digest !== row.digest) return save('conflict');
        return save('delivered');
      }
      // Only a definitive negative under a fence against late commits permits retry.
      if (evidence?.status !== 'absent-fenced') return save('uncertain');
      if (!Number.isSafeInteger(evidence.revision) || evidence.revision < 1)
        return save('uncertain');
      if (evidence.revision !== intent.revision) return save('conflict');

      await save('uncertain');
      // commit must atomically recheck binding, authorization, backup gate,
      // unique key + digest and expected revision with the actual mutation.
      // Exceptions propagate with the durable uncertainty marker intact.
      const receipt = await target.commit(intent, row.digest);
      if (receipt?.status === 'applied' && receipt.key === key && receipt.digest === row.digest)
        return save('delivered');
      if (receipt?.status === 'conflict') return save('conflict');
      if (receipt?.status === 'blocked') return view('blocked');
      if (receipt?.status === 'denied') return { status: 'denied' };
      return view('uncertain');
    });
  }

  async function recover(scope) {
    const current = scopeOf(scope);
    const results = [];
    try {
      for await (const key of journal.pending(current)) {
        id(key);
        try {
          const result = await deliver(current, key);
          results.push(result.status === 'denied' || result.status === 'missing'
            ? { key, status: result.status } : result);
        } catch {
          // A failed read or acknowledgement never authorizes another mutation.
          results.push({ key, status: 'unavailable' });
        }
      }
    } catch {
      // Enumeration failed. Keep the processed prefix without exposing journal errors.
      results.push({ status: 'incomplete' });
    }
    return results;
  }

  return { enqueue, deliver, recover };
}

module.exports = { deferredTaskWrite };
