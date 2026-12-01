const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

test(
  'dos sesiones comparten un crédito y SQLite lo conserva tras reiniciar',
  { timeout: 20000 },
  async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tortishop-http-'));
    let child, base;
    async function start() {
      child = spawn(process.execPath, [path.join(__dirname, 'start.cjs')], {
        env: {
          ...process.env,
          PORT: '0',
          HOST: '127.0.0.1',
          TORTISHOP_DB: path.join(dir, 'test.sqlite'),
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const [line] = await Promise.race([
        once(child.stdout, 'data'),
        once(child, 'exit').then(() => {
          throw Error('Servidor detenido');
        }),
      ]);
      base = 'http://127.0.0.1:' + Number(line.toString().trim().split(' ').at(-1));
    }
    async function stop() {
      if (child && child.exitCode === null && !child.signalCode) {
        const closed = once(child, 'exit');
        child.kill();
        await closed;
      }
    }
    t.after(async () => {
      await stop();
      rmSync(dir, { recursive: true, force: true });
    });
    const call = (route, token = '', body) =>
      fetch(base + '/api' + route, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
    async function login() {
      const r = await call('/login', '', { usuario: 'admin@tortishop.pe', clave: 'TortiDemo2026' });
      assert.equal(r.status, 200);
      return (await r.json()).token;
    }
    await start();
    assert.equal((await call('/creditos')).status, 401);
    const a = await login(),
      b = await login();
    assert.notEqual(a, b);
    const clientes = await (await call('/data/clientes', a)).json();
    const c = clientes.find((x) => x.nombres_razon_social === 'Cliente de prueba 1');
    const sucursales = await (await call('/data/sucursales', a)).json();
    const venta = await call('/creditos', a, {
      clienteId: c.cliente_id,
      sucursalId: sucursales[0].sucursal_id,
      entrada: {
        monto: 1000,
        modalidad: 'cuotas',
        cuotas: 3,
        fechaCompra: '2026-09-15',
        horaCompra: '10:00',
      },
    });
    const v = await venta.json();
    assert.equal(venta.status, 200, JSON.stringify(v));
    assert.equal(v.resultado.cronograma.length, 3);
    async function verify() {
      const list = await (await call('/creditos', b)).json();
      assert.deepEqual(
        list.map((x) => x.id),
        [v.id],
      );
    }
    await verify();
    await stop();
    await start();
    await verify();
    await call('/logout', a, {});
    assert.equal((await call('/session', a)).status, 401);
    await verify();
  },
);
