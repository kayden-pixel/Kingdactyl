import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const env = path.join(root, '.env');
if (fs.existsSync(env)) { console.log('Existing .env preserved.'); process.exit(0); }
fs.mkdirSync(path.join(root, 'minecraft'), { recursive: true });
fs.mkdirSync(path.join(root, 'data'), { recursive: true, mode: 0o700 });
const password = crypto.randomBytes(24).toString('base64url');
const values = {
 NODE_ENV: 'production', KINGDACTYL_HOST: '127.0.0.1', KINGDACTYL_PORT: '8080',
 KINGDACTYL_DATA_DIR: path.join(root, 'data'), KINGDACTYL_SERVER_DIR: path.join(root, 'minecraft'),
 KINGDACTYL_SERVER_WORKING_DIR: path.join(root, 'minecraft'), KINGDACTYL_JAR: 'server.jar',
 KINGDACTYL_JAVA_BIN: 'java', KINGDACTYL_JAVA_MEMORY: '-Xms1G -Xmx2G',
 KINGDACTYL_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
 KINGDACTYL_BOOTSTRAP_USER: 'owner', KINGDACTYL_BOOTSTRAP_PASSWORD: password,
 KINGDACTYL_AUTOSTART_MINECRAFT: '0', KINGDACTYL_TIMEZONE: 'UTC',
 KINGDACTYL_PUBLIC_HOST: 'localhost', KINGDACTYL_PUBLIC_PORT: '25565',
 KINGDACTYL_AI_ENABLED: '0', KINGDACTYL_AI_DISABLED: '1',
 KINGDACTYL_AI_URL: 'http://127.0.0.1:8092',
 KINGDACTYL_AI_INTERNAL_TOKEN: crypto.randomBytes(32).toString('hex'),
};
fs.writeFileSync(env, Object.entries(values).map(([k,v]) => `${k}=${JSON.stringify(v)}`).join('\n')+'\n', {mode:0o600,flag:'wx'});
console.log('Created private .env. Owner username: owner. Read its bootstrap password locally; do not share this file.');
console.log('Place your Minecraft JAR in minecraft/server.jar, configure Java and memory, then run npm start.');
