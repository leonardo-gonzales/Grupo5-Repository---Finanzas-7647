const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalStore } = require('./generated/app/core/services/local-store.js');

const assets = path.resolve(__dirname, '../dist/temptortishopbeta/browser');
const database = process.env.TORTISHOP_DB || path.join(__dirname, 'data', 'tortishop.sqlite');
fs.mkdirSync(path.dirname(database), { recursive: true });
const db = new DatabaseSync(database);
db.exec(
  'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS registros (clave TEXT PRIMARY KEY, valor TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sesiones (token TEXT PRIMARY KEY, usuario TEXT NOT NULL, vence INTEGER NOT NULL)',
);
const read = db.prepare('SELECT valor FROM registros WHERE clave=?');
const write = db.prepare(
  'INSERT INTO registros VALUES (?,?) ON CONFLICT(clave) DO UPDATE SET valor=excluded.valor',
);
const remove = db.prepare('DELETE FROM registros WHERE clave=?');
const storage = {
  getItem: (k) => read.get(k)?.valor ?? null,
  setItem: (k, v) => write.run(k, v),
  removeItem: (k) => remove.run(k),
};
let queue = Promise.resolve();

function programarCortes() {
  const trabajo = queue.then(() => {
    db.exec('BEGIN IMMEDIATE');
    try {
      createLocalStore(storage, null, undefined, true).procesarCortes();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
  queue = trabajo.catch((error) => console.error('No se pudo generar el cierre:', error.message));
}
programarCortes();
setInterval(programarCortes, 60_000).unref();

async function api(req, res, route) {
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method)) return res.writeHead(405).end();
  if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)
    return res.writeHead(403).end();
  let body;
  if (['POST', 'PUT'].includes(req.method)) {
    if (!req.headers['content-type']?.startsWith('application/json'))
      return res.writeHead(415).end();
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  }
  const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] || '';
  const transact = async () => {
    db.exec('BEGIN IMMEDIATE');
    try {
      let usuario = db
        .prepare('SELECT usuario FROM sesiones WHERE token=? AND vence>?')
        .get(token, Date.now())?.usuario;
      if (!usuario && !(route === '/login' && req.method === 'POST')) throw Error('Inicie sesión');
      const session = {
        getItem: () => usuario,
        setItem: (_, v) => {
          usuario = v;
        },
        removeItem: () => {
          usuario = null;
        },
      };
      const result = await createLocalStore(storage, session, undefined, true).request(
        route,
        req.method,
        body,
      );
      if (route === '/login' || route === '/logout') {
        db.prepare('DELETE FROM sesiones WHERE token=? OR vence<=?').run(token, Date.now());
        if (route === '/login') {
          result.token = randomBytes(32).toString('hex');
          db.prepare('INSERT INTO sesiones VALUES (?,?,?)').run(
            result.token,
            usuario,
            Date.now() + 8 * 3600000,
          );
        }
      }
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const work = queue.then(transact);
  queue = work.catch(() => {});
  const result = await work;
  res
    .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(result));
}

const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/'))
      return await api(req, res, url.pathname.slice(4) + url.search);
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
    let file = path.resolve(assets, '.' + decodeURIComponent(url.pathname));
    if (file !== assets && !file.startsWith(assets + path.sep)) return res.writeHead(404).end();
    if (!path.extname(file)) file = path.join(assets, 'index.html');
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return res.writeHead(404).end();
    const data =
      path.extname(file) === '.html'
        ? fs
            .readFileSync(file, 'utf8')
            .replace('<head>', '<head><meta name="tortishop-api" content="/api">')
        : fs.readFileSync(file);
    res
      .writeHead(200, {
        'Content-Type': types[path.extname(file)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(req.method === 'HEAD' ? undefined : data);
  } catch (error) {
    const internal = error.code || error instanceof TypeError;
    const status = internal
      ? 500
      : ['Credenciales incorrectas', 'Inicie sesión'].includes(error.message)
        ? 401
        : 400;
    res
      .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ error: internal ? 'Error interno del servidor' : error.message }));
  }
});
queue.then(() => server.listen(Number(process.env.PORT || 4200), process.env.HOST || '127.0.0.1', () =>
  console.log('TortiShop en puerto', server.address().port),
));
