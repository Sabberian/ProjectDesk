'use strict';
const path = require('node:path');
const {execFileSync} = require('node:child_process');

function probe(drive) {
  if (!/^[A-Z]:$/.test(drive)) throw Error('drive');
  const exe = path.join(process.env.SystemRoot || process.env.SYSTEMROOT, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = "$ErrorActionPreference='Stop';" +
    `$v=Get-CimInstance Win32_Volume -Filter "DriveLetter='${drive}'";` +
    "if($v.DirtyBitSet -eq $false){'clean'}elseif($v.DirtyBitSet -eq $true){'dirty'}";
  return execFileSync(exe, ['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:10000,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
}
function guard(folder, query = probe, platform = process.platform) {
  if (platform !== 'win32') return;
  const drive = path.win32.parse(path.win32.resolve(folder)).root.slice(0,2).toUpperCase();
  if (!/^[A-Z]:$/.test(drive)) return; // UNC has no local volume flag
  let status;
  try { status = query(drive); } catch {}
  if (status === 'clean') return;
  const reason = status === 'dirty' ? 'Windows требует проверки тома' : 'Не удалось определить состояние тома';
  throw Object.assign(Error(reason+' '+drive+' Копирование остановлено.'), {code:'EVOLUME'});
}
function serious(e) {
  return ['EVOLUME','EIO','EUCLEAN','UNKNOWN','ENODEV','ENXIO','EROFS'].includes(e?.code)
    || /(?:^|\b)(EIO|EUCLEAN|UNKNOWN|ENODEV|ENXIO|EROFS)\b|поврежден и не может быть прочитан|file or directory is corrupted/i.test(e?.message || '');
}
module.exports={guard,serious};
