'use strict';

// Runs Cairn entirely on this computer: a private PostgreSQL server, the web
// service, the two job workers and their R processes, all bound to 127.0.0.1
// and owned by the desktop app. Nothing else needs installing except R.
//
// Layout under <userData>/built-in:
//   settings.json   generated secrets and the last ports (owner-only)
//   postgres-16/    the database cluster
//   storage/ vault/ project files and uploads
//   r-service/      R's working folder (sessions, scratch)
//   logs/           one log per process

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const DB_NAME = 'cairn';
const DB_USER = 'cairn';
const START_TIMEOUT_MS = 180000;

function failure(code, message, extra = {}) { return Object.assign(new Error(message), { code, ...extra }); }

function freePort(preferred) {
  const tryPort = port => new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(null));
    server.listen(port, '127.0.0.1', () => {
      const { port: bound } = server.address();
      server.close(() => resolve(bound));
    });
  });
  return (async () => {
    const wanted = preferred && await tryPort(preferred);
    if (wanted) return wanted;
    // R's web server refuses ports above 49151, which is all Windows gives out.
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const bound = await tryPort(crypto.randomInt(20000, 49152));
      if (bound) return bound;
    }
    throw failure('BUILTIN_NO_PORTS', 'No free local ports were found for the built-in server.');
  })();
}

// Several consecutive free ports (R compute lanes use base + slot - 1).
async function freePortRange(count, preferred) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const base = attempt === 0 && preferred ? preferred : await freePort(0);
    if (!base || base + count > 49152) continue;
    let ok = true;
    for (let i = 0; i < count && ok; i += 1) ok = (await freePort(base + i)) === base + i;
    if (ok) return base;
  }
  throw failure('BUILTIN_NO_PORTS', 'No free local ports were found for the built-in server.');
}

function run(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: options.timeoutMs || 120000, ...options }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error });
    });
  });
}

function hex(bytes) { return crypto.randomBytes(bytes).toString('hex'); }

async function readSettings(file) {
  let saved = {};
  try { saved = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { /* first start */ }
  const settings = {
    databasePassword: /^[0-9a-f]{48}$/.test(saved.databasePassword || '') ? saved.databasePassword : hex(24),
    sessionSecret: /^[0-9a-f]{64}$/.test(saved.sessionSecret || '') ? saved.sessionSecret : hex(32),
    sessionEpoch: /^[0-9a-f]{32}$/.test(saved.sessionEpoch || '') ? saved.sessionEpoch : hex(16),
    ports: saved.ports && typeof saved.ports === 'object' ? saved.ports : {},
  };
  return settings;
}

async function writeSettings(file, settings) {
  await fsp.writeFile(file + '.tmp', JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
  await fsp.rename(file + '.tmp', file);
}

function postgresBinary(postgresDir, name) {
  return path.join(postgresDir, 'bin', process.platform === 'win32' ? `${name}.exe` : name);
}

function postgresEnv(postgresDir, base = process.env) {
  const env = { ...base, LC_ALL: 'C', LANG: 'C' };
  delete env.PGDATA; delete env.PGHOST; delete env.PGPORT; delete env.PGUSER; delete env.PGPASSWORD; delete env.PGDATABASE;
  const lib = path.join(postgresDir, 'lib');
  if (process.platform === 'linux') env.LD_LIBRARY_PATH = [lib, base.LD_LIBRARY_PATH].filter(Boolean).join(':');
  if (process.platform === 'darwin') env.DYLD_FALLBACK_LIBRARY_PATH = [lib, base.DYLD_FALLBACK_LIBRARY_PATH].filter(Boolean).join(':');
  if (process.platform === 'win32') env.PATH = [path.join(postgresDir, 'bin'), lib, base.PATH || base.Path].filter(Boolean).join(';');
  return env;
}

function createBuiltInServer(options) {
  const {
    dataDir, serverRoot, postgresDir,
    execPath = process.execPath,
    findRscript = () => null,
    onStatus = () => {},
    onExit = () => {},
    spawnImpl = spawn,
  } = options;
  const paths = {
    settings: path.join(dataDir, 'settings.json'),
    pgData: path.join(dataDir, 'postgres-16'),
    storage: path.join(dataDir, 'storage'),
    vault: path.join(dataDir, 'vault'),
    analysis: path.join(dataDir, 'r-service'),
    logs: path.join(dataDir, 'logs'),
  };
  let postgres = null;
  let runtime = null;
  let url = null;
  let starting = null;
  let stopping = null;
  const logFds = [];

  function logFd(name) {
    const fd = fs.openSync(path.join(paths.logs, `${name}.log`), 'a', 0o600);
    logFds.push(fd);
    return fd;
  }

  async function rotateLogs() {
    // Keep one previous log per process so a failed start can still be read.
    for (const name of await fsp.readdir(paths.logs).catch(() => [])) {
      if (!name.endsWith('.log')) continue;
      const file = path.join(paths.logs, name);
      const stat = await fsp.stat(file).catch(() => null);
      if (stat && stat.size > 0) await fsp.rename(file, file.replace(/\.log$/, '.previous.log')).catch(() => {});
    }
  }

  async function initCluster(settings) {
    if (fs.existsSync(path.join(paths.pgData, 'PG_VERSION'))) return;
    onStatus('Creating the database (first start only)…');
    await fsp.rm(paths.pgData, { recursive: true, force: true });
    const pwfile = path.join(dataDir, '.initdb-password');
    await fsp.writeFile(pwfile, settings.databasePassword + '\n', { mode: 0o600 });
    try {
      const result = await run(postgresBinary(postgresDir, 'initdb'), ['-D', paths.pgData, '-U', DB_USER,
        '--auth=scram-sha-256', `--pwfile=${pwfile}`, '-E', 'UTF8', '--locale=C'], { env: postgresEnv(postgresDir) });
      if (result.code !== 0) {
        await fsp.writeFile(path.join(paths.logs, 'initdb.log'), result.stdout + result.stderr);
        await fsp.rm(paths.pgData, { recursive: true, force: true });
        throw failure('BUILTIN_DATABASE_INIT_FAILED', 'The built-in database could not be created. See logs/initdb.log in the app data folder.');
      }
    } finally { await fsp.rm(pwfile, { force: true }); }
  }

  // A database left running by an earlier copy of the app that did not quit
  // cleanly is stopped first, so this start owns it.
  async function stopStrayPostgres() {
    if (!fs.existsSync(path.join(paths.pgData, 'postmaster.pid'))) return;
    const env = postgresEnv(postgresDir);
    const status = await run(postgresBinary(postgresDir, 'pg_ctl'), ['status', '-D', paths.pgData], { env });
    if (status.code === 0) await run(postgresBinary(postgresDir, 'pg_ctl'), ['stop', '-D', paths.pgData, '-m', 'fast', '-w', '-t', '60'], { env });
  }

  async function connectDatabase(settings, port, database) {
    const { Client } = require(path.join(serverRoot, 'node_modules', 'pg'));
    const client = new Client({ host: '127.0.0.1', port, user: DB_USER, password: settings.databasePassword, database });
    await client.connect();
    return client;
  }

  async function startPostgres(settings) {
    await initCluster(settings);
    await stopStrayPostgres();
    const port = await freePort(settings.ports.database);
    settings.ports.database = port;
    onStatus('Starting the database…');
    const args = ['-p', String(port), '-c', 'listen_addresses=127.0.0.1',
      '-c', 'unix_socket_directories=', '-c', 'max_connections=60'];
    const env = postgresEnv(postgresDir);
    const current = { port, exited: false };
    postgres = current;
    const exited = reason => {
      if (postgres !== current || current.exited) return;
      current.exited = true;
      if (!stopping && !starting) onExit(failure('BUILTIN_DATABASE_STOPPED', `The built-in database stopped (${reason}).`));
    };
    if (process.platform === 'win32') {
      // pg_ctl starts postgres with a restricted token even if the desktop
      // was opened by an administrator. A direct postgres.exe launch refuses
      // elevated tokens. Keep paths outside the server option string.
      // On Windows pg_ctl launches a long-lived command process which
      // inherits its standard handles. execFile would wait for its pipes to
      // close until database shutdown. Log to a file and await pg_ctl itself.
      const fd = logFd('postgres');
      const code = await new Promise((resolve, reject) => {
        const launcher = spawnImpl(postgresBinary(postgresDir, 'pg_ctl'),
          ['start', '-D', paths.pgData, '-o', args.join(' '), '-w', '-t', '60'],
          { env, stdio: ['ignore', fd, fd], windowsHide: true });
        launcher.once('error', reject);
        launcher.once('exit', resolve);
      });
      if (code !== 0) {
        throw failure('BUILTIN_DATABASE_START_FAILED', 'The built-in database did not start. See logs/postgres.log in the app data folder.');
      }
      // pg_ctl exits once ready. Watch the server process it started.
      const pid = Number((await fsp.readFile(path.join(paths.pgData, 'postmaster.pid'), 'utf8')).split(/\r?\n/)[0]);
      if (!Number.isSafeInteger(pid) || pid <= 0) throw failure('BUILTIN_DATABASE_START_FAILED', 'Invalid database process ID.');
      current.monitor = setInterval(() => {
        try { process.kill(pid, 0); } catch (error) {
          if (error.code === 'ESRCH') { clearInterval(current.monitor); exited('process exited'); }
        }
      }, 5000);
      current.monitor.unref();
    } else {
      const fd = logFd('postgres');
      current.child = spawnImpl(postgresBinary(postgresDir, 'postgres'), ['-D', paths.pgData, ...args],
        { env, stdio: ['ignore', fd, fd], windowsHide: true });
      current.child.once('error', error => exited(error.code));
      current.child.once('exit', (code, signal) => exited(signal || code));
    }
    const deadline = Date.now() + 60000;
    for (;;) {
      if (postgres.exited) throw failure('BUILTIN_DATABASE_START_FAILED', 'The built-in database did not start. See logs/postgres.log in the app data folder.');
      try {
        const client = await connectDatabase(settings, port, 'postgres');
        try {
          const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB_NAME]);
          if (!exists.rowCount) await client.query(`CREATE DATABASE ${DB_NAME} OWNER ${DB_USER}`);
        } finally { await client.end().catch(() => {}); }
        return port;
      } catch (error) {
        if (Date.now() > deadline) throw failure('BUILTIN_DATABASE_START_FAILED', `The built-in database did not accept connections (${error.code || error.message}).`);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }
  }

  function serverEnv(settings, ports, databasePort, rscript) {
    const databaseUrl = `postgres://${DB_USER}:${settings.databasePassword}@127.0.0.1:${databasePort}/${DB_NAME}`;
    const keep = {};
    // Only what R and Node need from the desktop's own environment.
    for (const name of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR',
      'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramW6432', 'R_HOME', 'R_USER', 'R_LIBS',
      'R_LIBS_USER', 'R_LIBS_SITE', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'USER', 'USERNAME', 'LOGNAME', 'SHELL']) {
      if (process.env[name] !== undefined) keep[name] = process.env[name];
    }
    const origin = `http://127.0.0.1:${ports.web}`;
    return {
      ...keep,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'development',
      CAIRN_DESKTOP_BUILT_IN: '1',
      APP_DEPLOYMENT_MODE: 'private',
      CAIRN_OPEN_DEVELOPMENT: '1',
      DATABASE_URL: databaseUrl,
      SESSION_SECRET: settings.sessionSecret,
      SESSION_EPOCH: settings.sessionEpoch,
      FRONTEND_ORIGIN: origin,
      PORT: String(ports.web),
      PLUMBER_PORT: String(ports.plumber),
      R_COMPUTE_PORT: String(ports.compute),
      JOB_WORKER_HEALTH_PORT: String(ports.health),
      // Quitting the app should not wait ten minutes for a long analysis; an
      // interrupted run is marked failed and can be started again.
      JOB_WORKER_DRAIN_TIMEOUT_MS: '15000',
      STORAGE_ROOT: paths.storage,
      VAULT_ROOT: paths.vault,
      ANALYSIS_ROOT: paths.analysis,
      ...(rscript ? { RSCRIPT_PATH: rscript } : {}),
    };
  }

  async function waitForWeb(webUrl, signalExited) {
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      if (signalExited()) throw failure('BUILTIN_SERVER_START_FAILED', 'The built-in server stopped while starting. See logs/web.log in the app data folder.');
      try {
        const response = await fetch(new URL('/api/service/compatibility', webUrl), { signal: AbortSignal.timeout(3000) });
        if (response.ok) return;
      } catch { /* not listening yet */ }
      if (Date.now() > deadline) throw failure('BUILTIN_SERVER_START_FAILED', 'The built-in server did not start in time. See logs/web.log in the app data folder.');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  async function doStart() {
    if (!fs.existsSync(postgresBinary(postgresDir, 'postgres'))) {
      throw failure('BUILTIN_NOT_PACKAGED', 'This copy of the app does not include the built-in database. Run npm run desktop:prepare, or connect to a server instead.');
    }
    for (const dir of [dataDir, paths.storage, paths.vault, paths.analysis, paths.logs]) await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    await rotateLogs();
    const settings = await readSettings(paths.settings);
    const rscript = findRscript();
    const databasePort = await startPostgres(settings);
    const ports = {
      web: await freePort(settings.ports.web),
      plumber: await freePort(settings.ports.plumber),
      compute: await freePortRange(2, settings.ports.compute),
      health: await freePortRange(2, settings.ports.health),
    };
    settings.ports = { ...settings.ports, ...ports };
    await writeSettings(paths.settings, settings);
    const env = serverEnv(settings, ports, databasePort, rscript);

    onStatus('Preparing the database…');
    const schemaFd = logFd('schema');
    const schema = await new Promise((resolve) => {
      const child = spawnImpl(execPath, [path.join(serverRoot, 'scripts', 'init-postgres.js')],
        { cwd: serverRoot, env, stdio: ['ignore', schemaFd, schemaFd], windowsHide: true });
      child.on('error', () => resolve(1));
      child.on('exit', code => resolve(code));
    });
    if (schema !== 0) throw failure('BUILTIN_SCHEMA_FAILED', 'The built-in database could not be prepared. See logs/schema.log in the app data folder.');

    onStatus('Starting Cairn…');
    const { createDevRuntime } = require(path.join(serverRoot, 'scripts', 'dev-runtime.js'));
    let exited = false;
    runtime = createDevRuntime({
      root: serverRoot,
      env,
      vite: false,
      execPath,
      stdio: (label, ipc) => { const fd = logFd(label); return ['ignore', fd, fd, ...(ipc ? ['ipc'] : [])]; },
      logger: { log: () => {} },
      exit: (code) => {
        exited = true;
        if (!stopping) onExit(failure('BUILTIN_SERVER_STOPPED', `The built-in server stopped (${code}). See the logs folder in the app data folder.`));
      },
    });
    runtime.start();
    const webUrl = `http://127.0.0.1:${ports.web}`;
    await waitForWeb(webUrl, () => exited);
    url = webUrl;
    return { url, rscript };
  }

  async function start() {
    if (url) return { url };
    if (starting) return starting;
    stopping = null;
    starting = doStart().catch(async (error) => {
      await stop().catch(() => {});
      stopping = null;
      throw error;
    }).finally(() => { starting = null; });
    return starting;
  }

  async function stopPostgres() {
    if (!postgres) return;
    const current = postgres;
    postgres = null;
    clearInterval(current.monitor);
    if (current.exited) return;
    const exited = current.child && new Promise(resolve => current.child.once('exit', resolve));
    // pg_ctl works on every platform (Windows has no SIGINT for a child).
    const result = await run(postgresBinary(postgresDir, 'pg_ctl'), ['stop', '-D', paths.pgData, '-m', 'fast', '-w', '-t', '30'], { env: postgresEnv(postgresDir) });
    if (!current.child) return;
    if (result.code !== 0) current.child.kill();
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 10000))]);
  }

  function stop() {
    if (stopping) return stopping;
    stopping = (async () => {
      url = null;
      if (runtime) {
        const current = runtime;
        runtime = null;
        await current.stop(0).catch(() => {});
      }
      await stopPostgres();
      for (const fd of logFds.splice(0)) { try { fs.closeSync(fd); } catch { /* already closed */ } }
    })();
    return stopping;
  }

  return { start, stop, paths, get url() { return url; } };
}

module.exports = { createBuiltInServer, freePort, freePortRange, postgresEnv, readSettings };
