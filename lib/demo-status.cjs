const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

const task = '\\MOEX-Monthly-Local-Demo';
const states = ['unknown', 'disabled', 'queued', 'ready', 'running'];
const script = [
  "$ErrorActionPreference = 'Stop'",
  "$service = New-Object -ComObject Schedule.Service",
  "$service.Connect()",
  "$entry = $service.GetFolder('\\').GetTask('MOEX-Monthly-Local-Demo')",
  "if ($entry.Path -cne '\\MOEX-Monthly-Local-Demo') { throw 'Unexpected task' }",
  '[Console]::WriteLine([int]$entry.State)'
].join('\n');

function granted(dataHome, store) {
  try {
    const grant = JSON.parse(fs.readFileSync(path.join(dataHome, 'demo-status-grant.json'), 'utf8'));
    return grant.root === store.root && grant.projectId === store.project().id;
  } catch { return false; }
}

async function readStatus(run = promisify(execFile)) {
  const system = path.join(process.env.SystemRoot, 'System32');
  const exe = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const {stdout} = await run(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    {cwd:system, windowsHide:true, timeout:10000, maxBuffer:8192});
  const code = stdout.trim();
  if (!/^[0-4]$/.test(code)) throw Error('Некорректный ответ Планировщика');
  return {task, state:states[Number(code)], observedAt:new Date().toISOString(), source:'ProjectDesk / Windows Task Scheduler'};
}

module.exports = {granted, readStatus};
