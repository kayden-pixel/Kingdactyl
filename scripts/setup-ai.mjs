import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
const root = fileURLToPath(new URL('..', import.meta.url));
const python =
  process.env.KINGDACTYL_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
function run(exe, args) {
  const r = spawnSync(exe, args, { cwd: root, stdio: 'inherit', shell: false });
  if (r.error || r.status !== 0)
    throw Error('AI setup failed. Check the prerequisite or command output.');
}
run(python, [
  '-c',
  'import sys; assert (3,12) <= sys.version_info[:2] < (3,14), "Python 3.12 or 3.13 is required"',
]);
const venv = path.join(root, '.venv-ai');
if (!fs.existsSync(venv)) run(python, ['-m', 'venv', venv]);
const exe = path.join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
run(exe, ['-m', 'pip', 'install', '--require-hashes', '-r', 'ai_engine/requirements.lock']);
console.log(
  'AI dependencies installed. Configure private .env as described in docs/AI.md. No provider credentials are required to install.',
);
