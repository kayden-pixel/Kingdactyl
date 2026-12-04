import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';
const root = fileURLToPath(new URL('..', import.meta.url));
process.loadEnvFile(path.join(root, '.env'));
if (
  !process.env.KINGDACTYL_AI_INTERNAL_TOKEN ||
  process.env.KINGDACTYL_AI_INTERNAL_TOKEN.length < 32
)
  throw Error('Configure a private AI internal token of at least 32 characters.');
const python = path.join(
  root,
  '.venv-ai',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
const child = spawn(
  python,
  [
    '-m',
    'uvicorn',
    'ai_engine.app:app',
    '--host',
    '127.0.0.1',
    '--port',
    '8092',
    '--workers',
    '1',
    '--no-access-log',
  ],
  { cwd: root, stdio: 'inherit', shell: false },
);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', () => {
  console.error('AI virtual environment missing. Run npm run setup:ai.');
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
