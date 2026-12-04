import { execFileSync, spawn } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { beforeAll, expect, test } from 'vitest';

const raiz = new URL('..', import.meta.url);
beforeAll(() => { execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json'], { cwd: raiz }); }, 60000);

/** Arranca la CLI y devuelve su salida hasta que imprime la línea de arranque o termina. */
function cli(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['dist/cli.js', ...args], { cwd: raiz });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; if (out.includes('Admin:')) p.kill(); });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

test('--port 0 imprime el puerto real', async () => {
  const r = await cli(['--port', '0']);
  expect(r.out).toMatch(/http:\/\/127\.0\.0\.1:[1-9]\d*\/wlpl/);
});

test('IPv6 entre corchetes', async () => {
  const r = await cli(['--host', '::1', '--port', '0']);
  expect(r.out).toMatch(/http:\/\/\[::1\]:\d+/);
});

test('opción desconocida -> mensaje y uso, sin traza', async () => {
  const r = await cli(['--bogus']);
  expect(r.code).toBe(2);
  expect(r.err).toContain('Uso:');
  expect(r.err).not.toMatch(/\n\s+at /);
});

test('puerto ocupado -> mensaje claro y salida 1', async () => {
  const ocupado: Server = await new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => res(s)); });
  const r = await cli(['--port', String((ocupado.address() as AddressInfo).port)]);
  ocupado.close();
  expect(r.code).toBe(1);
  expect(r.err).toMatch(/en uso/);
  expect(r.err).not.toMatch(/\n\s+at /);
});

test('fichero de datos corrupto -> mensaje claro y salida 1', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const f = join(mkdtempSync(join(tmpdir(), 'vf-cli-')), 'd.json');
  writeFileSync(f, '{');
  const r = await cli(['--port', '0', '--data', f]);
  expect(r.code).toBe(1);
  expect(r.err).toContain('no es un estado válido');
  expect(r.err).not.toMatch(/\n\s+at /);
});
