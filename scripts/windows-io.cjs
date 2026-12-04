'use strict';
// Windows-only production IO. Not exercised by the pure suite.
// PowerShell is used only to read FILE_ATTRIBUTE_REPARSE_POINT, which Node
// Stats does not expose for every Windows reparse tag.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path').win32;
function windowsIO() {
  if (process.platform !== 'win32') throw new Error('Windows IO required');
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !/^[A-Z]:\\[A-Za-z0-9 _-]+$/.test(systemRoot)) throw new Error('SystemRoot invalid');
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return {
    async inspect(p) {
      // UTF8/base64 is data; the only interpolated alphabet is [A-Za-z0-9+/=].
      const encoded = Buffer.from(p, 'utf8').toString('base64');
      const script = "$ErrorActionPreference='Stop'; $p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
        encoded + "')); $i=Get-Item -Force -LiteralPath $p; [int]$i.Attributes";
      const result = execFileSync(powershell, ['-NoProfile','-NonInteractive','-Command',script],
        { encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 4096 }).trim();
      if (!/^\d+$/.test(result)) throw new Error('Unknown file attributes');
      const attributes = Number(result);
      if (!Number.isSafeInteger(attributes)) throw new Error('Invalid file attributes');
      const s = fs.lstatSync(p);
      return {
        reparse: (attributes & 1024) !== 0, symlink: s.isSymbolicLink(),
        file: s.isFile(), directory: s.isDirectory(), links: s.nlink,
        size: s.size, realPath: fs.realpathSync.native(p)
      };
    },
    chunks(p) { return fs.createReadStream(p, { highWaterMark: 64 * 1024 }); }
  };
}
module.exports = { windowsIO };
