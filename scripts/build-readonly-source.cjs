'use strict';
// P5 only: invoke through the approved build recipe + shared serial gate.
// No downloads, SDK setup, shell, production profile or installation writes.
// All generated files stay in the recipe's .work stage. P4 packages only the
// production EXE and manifest; fixture EXE must never enter installed resources.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const stage = path.join(root, '.work/work17-readonly-source/build');
const source = path.join(root, 'native/readonly-source');
const cmake = 'C:/Program Files/Microsoft Visual Studio/2022/Community/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe';
function run(args) {
  const result = spawnSync(cmake, args, {
    cwd: root, shell: false, windowsHide: true, stdio: 'inherit',
    timeout: 300000, env: { ...process.env, CMAKE_BUILD_PARALLEL_LEVEL: '1' },
  });
  if (result.error || result.signal || result.status !== 0) throw new Error('Native reader build failed');
}
function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.argv.length !== 2)
    throw new Error('Expected Windows x64, no command arguments');
  if (!fs.statSync(cmake).isFile()) throw new Error('Approved CMake is unavailable');
  fs.mkdirSync(stage, { recursive: true });
  run(['-S', source, '-B', stage, '-G', 'Visual Studio 17 2022', '-A', 'x64',
    '-DCMAKE_SYSTEM_VERSION=10.0.22621.0', '-DPD_BUILD_READER_FIXTURES=ON']);
  run(['--build', stage, '--config', 'Release', '--parallel', '1']);
  const executable = path.join(stage, 'Release/readonly-source.exe');
  const bytes = fs.readFileSync(executable);
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw new Error('Native binary exceeds budget');
  const manifest = {
    schema: 1, protocol: 1, version: 'pdr-1.0.0',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    windowsValidation: { status: 'pending', receiptSha256: null },
  };
  fs.writeFileSync(path.join(stage, 'readonly-source.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'w' });
  // This is a build summary, NOT a successful validation receipt.
  process.stdout.write(JSON.stringify({
    executable, fixture: path.join(stage, 'Release/readonly-source-fixture.exe'),
    manifest: path.join(stage, 'readonly-source.json'), sha256: manifest.sha256,
    readerEnabled: false, validation: 'NOT RUN',
  }) + '\n');
}
if (require.main === module) {
  try { main(); } catch (error) {
    process.stderr.write(error.message + '\n'); process.exitCode = 1;
  }
}
