import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { hashPassword } from './auth/password.js';
import { KingDactylServer } from './server.js';
import type { Role } from './contract.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Creates the first administrator when the database is empty.
 *
 * The password must come from the environment. It is never accepted as
 * a command line argument, so it cannot end up in the process list or a
 * shell history.
 */
async function bootstrapUser(
  db: ReturnType<typeof openDatabase>,
  username: string,
  password: string,
): Promise<void> {
  const row = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  if (row.count > 0) return;

  if (!password) {
    console.warn(
      '\n  No users exist yet and KINGDACTYL_BOOTSTRAP_PASSWORD is not set.\n' +
        '  Set it and restart to create the first administrator, for example:\n' +
        '    KINGDACTYL_BOOTSTRAP_PASSWORD="<a long random password>" npm start\n',
    );
    return;
  }

  if (password.length < 12) {
    throw new Error('KINGDACTYL_BOOTSTRAP_PASSWORD must be at least 12 characters long.');
  }

  const passwordHash = await hashPassword(password);
  db.prepare(
    'INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)',
  ).run(username, passwordHash, 'owner' satisfies Role, new Date().toISOString());

  console.log(`Created the initial administrator account "${username}".`);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDatabase(config.databaseFile);

  await bootstrapUser(db, config.bootstrapUser, config.bootstrapPassword);

  if (!fs.existsSync(config.serverDir)) {
    console.warn(
      `The Minecraft server directory ${config.serverDir} does not exist. ` +
        'Create it and place the server jar there before starting the server from the panel.',
    );
  }

  const server = new KingDactylServer(config, db);

  // Serve the built frontend when it is present next to the server build.
  const webRoot = path.resolve(here, '..', '..', 'web', 'dist');
  if (fs.existsSync(webRoot)) {
    const express = (await import('express')).default;
    server.app.use(express.static(webRoot));
    server.app.get(/^(?!\/api|\/socket\.io).*/, (_req, res) => {
      res.sendFile(path.join(webRoot, 'index.html'), { dotfiles: 'allow' });
    });
    console.log(`Serving the KingDactyl frontend from ${webRoot}.`);
  } else {
    console.log('No built frontend found. Run "npm run build" to produce web/dist.');
  }

  await server.start();

  console.log('');
  console.log('  KingDactyl is running.');
  console.log(`  Panel:  http://${config.host}:${config.port}`);
  console.log(`  Server: ${config.serverDir}`);
  console.log(`  Minecraft address: ${config.publicHost}:${config.publicPort}`);
  console.log('');

  // Optionally bring the Minecraft server up with the panel, so a container
  // restart returns the whole service without an operator.
  //
  // The start is retried a few times: right after a panel restart the
  // previous server process can still hold the port for a moment, and one
  // failed attempt should not leave the server down.
  let shuttingDown = false;
  if (process.env.KINGDACTYL_AUTOSTART_MINECRAFT === '1') {
    const attempt = async (round: number): Promise<void> => {
      if (shuttingDown) return;
      try {
        await server.startMinecraft();
        console.log('The Minecraft server was started automatically.');
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        if (round >= 5) {
          console.error(
            `The Minecraft server could not be started automatically after ${round} attempts: ${message}`,
          );
          return;
        }
        console.error(
          `The Minecraft server could not be started automatically (attempt ${round} of 5): ${message}. ` +
            'Retrying in 15 seconds.',
        );
        const timer = setTimeout(() => void attempt(round + 1), 15_000);
        timer.unref?.();
      }
    };
    setTimeout(() => void attempt(1), 5000);
  }

  const shutdown = async (signal: string): Promise<void> => {
    shuttingDown = true;
    console.log(`\nReceived ${signal}, shutting down.`);
    await server.stop();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('KingDactyl failed to start:');
  console.error(error);
  process.exit(1);
});
