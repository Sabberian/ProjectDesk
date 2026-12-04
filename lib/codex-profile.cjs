const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomUUID} = require('node:crypto');
const {findSession} = require('./chat-recovery.cjs');

const sharedDirectories = ['skills', 'plugins', 'rules', 'vendor_imports'];
const sharedFiles = ['config.toml', 'AGENTS.md'];

// Keep credentials, chat databases, indexes and rollouts local to each profile.
function prepare(home, personal) {
  fs.mkdirSync(home, {recursive: true, mode: 0o700});
  if (fs.realpathSync(home) === fs.realpathSync(personal)) throw Error('Для ProjectDesk нужен отдельный профиль Codex');
  for (const name of [...sharedDirectories, ...sharedFiles]) {
    const source = path.join(personal, name);
    const target = path.join(home, name);
    if (!fs.existsSync(source) || fs.existsSync(target)) continue;
    const directory = sharedDirectories.includes(name);
    try {
      fs.symlinkSync(source, target, directory && process.platform === 'win32' ? 'junction' : directory ? 'dir' : 'file');
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      if (!directory && error.code === 'EPERM') fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      else throw error;
    }
  }
  return home;
}

// A saved ProjectDesk session may predate the private profile. Import only
// the exact rollout named by its runtime record, before starting app-server.
function importSession(home, personal, id) {
  if (!id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
  if (findSession(home, id, false)) return;
  const source = findSession(personal, id, false);
  if (!source) return;
  const target = path.join(home, path.relative(personal, source));
  fs.mkdirSync(path.dirname(target), {recursive: true});
  const tmp = target + '.' + randomUUID() + '.tmp';
  try {
    const before = fs.statSync(source);
    fs.copyFileSync(source, tmp, fs.constants.COPYFILE_EXCL);
    const after = fs.statSync(source);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw Error('История Codex изменилась во время переноса. Повторите после завершения хода.');
    try { fs.linkSync(tmp, target); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  } finally { fs.rmSync(tmp, {force:true}); }
}
function location(dataHome) {
  const defaultData=process.env.APPDATA && path.join(process.env.APPDATA, 'project-desk');
  if (process.platform === 'win32' && defaultData && process.env.LOCALAPPDATA &&
      path.resolve(dataHome).toLowerCase() === path.resolve(defaultData).toLowerCase()) {
    return path.join(process.env.LOCALAPPDATA, 'ProjectDesk', 'CodexProfile');
  }
  return path.resolve(dataHome) + '.codex-profile';
}
function personalHome() { return process.env.CODEX_HOME || path.join(os.homedir(), '.codex'); }
module.exports = {prepare, importSession, location, personalHome};
