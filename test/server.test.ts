import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { crearServidor, RUTA_QR, RUTA_SOAP } from '../src/server.js';
import { validarSobre } from '../src/xml.js';
import { alta, regFactu } from './helpers.js';

const servidor = crearServidor();
let base = '';
beforeAll(async () => {
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => servidor.close(() => r())));
beforeEach(async () => { await fetch(`${base}/_sim/reset`, { method: 'POST' }); });

const soap = (xml: string) => fetch(`${base}${RUTA_SOAP}`, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=UTF-8' }, body: xml });
const fallo = (f: object) => fetch(`${base}/_sim/faults`, { method: 'POST', body: JSON.stringify(f) });
const ejemplo = (f: string) => readFileSync(new URL(`../examples/${f}`, import.meta.url), 'utf8');

describe('extremo a extremo por HTTP', () => {
  test('ejemplos: alta, alta encadenada, anulación y consulta', async () => {
    for (const f of ['alta-primer-registro.xml', 'alta-encadenada.xml', 'anulacion.xml']) {
      const r = await soap(ejemplo(f));
      const body = await r.text();
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toContain('text/xml');
      expect(body).toContain('<sfR:EstadoEnvio>Correcto</sfR:EstadoEnvio>');
      expect((await validarSobre(body)).valido).toBe(true);
    }
    const c = await soap(ejemplo('consulta.xml'));
    const body = await c.text();
    expect(body).toContain('<sfLRRC:EstadoRegistro>Anulado</sfLRRC:EstadoRegistro>');
    expect((await validarSobre(body)).valido).toBe(true);

    const registros = await (await fetch(`${base}/_sim/records`)).json() as unknown[];
    expect(registros).toHaveLength(2);
  });

  test('GET al endpoint SOAP -> Fault 4135', async () => {
    const r = await fetch(`${base}${RUTA_SOAP}`);
    expect(r.status).toBe(500);
    expect(await r.text()).toContain('Codigo[4135]');
  });
});

describe('inyección de fallos', () => {
  test('error forzado durante N peticiones y luego vuelve a la normalidad', async () => {
    expect((await fallo({ type: 'error', code: 1100, count: 2 })).status).toBe(201);
    expect(await (await soap(regFactu([alta({ num: 'I-1' }).xml]))).text()).toContain('<sfR:CodigoErrorRegistro>1100</sfR:CodigoErrorRegistro>');
    expect(await (await soap(regFactu([alta({ num: 'I-1' }).xml]))).text()).toContain('1100');
    expect(await (await soap(regFactu([alta({ num: 'I-1' }).xml]))).text()).toContain('<sfR:EstadoEnvio>Correcto</sfR:EstadoEnvio>');
  });

  test('SOAP Fault, HTTP 503 y retardo', async () => {
    await fallo({ type: 'soap-fault', faultstring: 'Caído' });
    await fallo({ type: 'http', status: 503 });
    await fallo({ type: 'delay', ms: 300 });
    const env = regFactu([alta({ num: 'I-2' }).xml]);

    const f = await soap(env);
    expect(f.status).toBe(500);
    expect(await f.text()).toContain('<faultstring>Caído</faultstring>');
    expect((await soap(env)).status).toBe(503);
    const t0 = Date.now();
    const lento = await soap(env);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
    expect(lento.status).toBe(200);
    expect(await (await fetch(`${base}/_sim/faults`)).json()).toEqual([]);
  });

  test('rechaza definiciones de fallo no válidas', async () => {
    expect((await fallo({ type: 'http', status: 200 })).status).toBe(400);
    expect((await fallo({ type: 'nada' })).status).toBe(400);
    expect((await fetch(`${base}/_sim/faults`, { method: 'POST', body: '{' })).status).toBe(400);
  });
});

describe('cotejo QR (ValidarQR)', () => {
  const qr = (q: string) => fetch(`${base}${RUTA_QR}?${q}`);

  test('factura registrada -> Encontrada; importe distinto o inexistente -> No encontrada', async () => {
    await soap(regFactu([alta({ num: 'Q/1&2' }).xml.replace('Q/1&2', 'Q/1&amp;2')]));
    const ok = await (await qr('nif=89890001K&numserie=Q%2F1%262&fecha=01-12-2026&importe=121&formato=json')).json();
    expect(ok).toMatchObject({ status: 'OK', mensaje: 'Encontrada', respuesta: { resultado: '00', importe: '121.00' } });
    const mal = await (await qr('nif=89890001K&numserie=Q%2F1%262&fecha=01-12-2026&importe=121.5&formato=json')).json();
    expect(mal).toMatchObject({ status: 'OK', mensaje: 'No encontrada', respuesta: { resultado: '01' } });
  });

  test('errores de parámetros con los códigos de la especificación QR', async () => {
    const faltan = await (await qr('nif=89890001K&numserie=A&formato=json')).json();
    expect(faltan).toMatchObject({ status: 'KO', codigo_error: '1003.1004' });
    const importe = await (await qr('nif=89890001K&numserie=A&fecha=01-01-2025&importe=7,2&formato=json')).json();
    expect(importe).toMatchObject({ status: 'KO', codigo_error: '2005', mensaje: 'El importe tiene un formato incorrecto' });
    const nif = await (await qr('nif=891K&numserie=A&fecha=01-01-2025&importe=1&formato=json')).json();
    expect(nif).toMatchObject({ codigo_error: '2001' });
  });

  test('sin formato=json responde HTML', async () => {
    const r = await qr('nif=89890001K&numserie=A&fecha=01-01-2025&importe=1');
    expect(r.headers.get('content-type')).toContain('text/html');
    expect(await r.text()).toContain('No encontrada');
  });
});
