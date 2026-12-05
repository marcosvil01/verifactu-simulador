import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { nifValido } from '../src/censo.js';
import { crearServidor, RUTA_SOAP } from '../src/server.js';
import { alta, NIF, regFactu } from './helpers.js';

const servidor = crearServidor({ tiempoEspera: 60 });
let base = '';
beforeAll(async () => {
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => servidor.close(() => r())));

const JSON_CT = { 'Content-Type': 'application/json' };
const admin = (metodo: string, ruta: string, cuerpo?: unknown) =>
  fetch(`${base}/_sim/${ruta}`, { method: metodo, headers: JSON_CT, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
const soap = async (xml: string) => (await fetch(`${base}${RUTA_SOAP}`, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=UTF-8' }, body: xml })).text();
const informe = async () => (await admin('GET', 'report')).json() as Promise<{
  resultado: string; totales: Record<string, number>; comprobaciones: Array<{ id: string; nivel: string; total: number; explicacion: string }>;
}>;
const comprobacion = async (id: string) => (await informe()).comprobaciones.find((c) => c.id === id)!;
const conIncidencia = (xml: string) => xml.replace('</sum1:ObligadoEmision>', '</sum1:ObligadoEmision><sum1:RemisionVoluntaria><sum1:Incidencia>S</sum1:Incidencia></sum1:RemisionVoluntaria>');

const CENSO = [{ nif: NIF, nombre: 'Empresa de prueba SL' }, { nif: 'B00000034', nombre: 'Cliente SA' }];

beforeEach(async () => {
  await admin('POST', 'reset', {});
  await admin('DELETE', 'censo');
  await admin('POST', 'clock', { now: '2026-12-01T12:00:00+01:00', fijo: true });
});

describe('NIF', () => {
  test('letra y dígito de control', () => {
    for (const v of ['89890001K', '12345678Z', '87654321X', 'X1234567L', 'B75777847', 'B00000034', 'Q1234567D']) expect(nifValido(v)).toBe(true);
    // Q lleva letra de control y B, dígito: el mismo control en la otra forma no vale.
    for (const v of ['12345678A', 'X1234567A', 'B75777840', 'Q12345674', 'B7577784G', 'ABC', '']) expect(nifValido(v)).toBe(false);
  });
});

describe('censo simulado', () => {
  test('sin censo no se comprueba nada; con censo, NIF y nombre deben estar', async () => {
    expect(await soap(regFactu([alta({ num: 'C-1' }).xml]))).toContain('<sfR:EstadoEnvio>Correcto</sfR:EstadoEnvio>');

    await admin('POST', 'reset', {});
    expect((await admin('PUT', 'censo', CENSO)).status).toBe(200);
    expect(await soap(regFactu([alta({ num: 'C-1' }).xml]))).toContain('<sfR:EstadoEnvio>Correcto</sfR:EstadoEnvio>');

    // Destinatario fuera del censo: 1193 en la línea
    await admin('PUT', 'censo', [CENSO[0]]);
    const linea = await soap(regFactu([alta({ num: 'C-2' }).xml]));
    expect(linea).toContain('<sfR:CodigoErrorRegistro>1193</sfR:CodigoErrorRegistro>');

    // Obligado fuera del censo o con otro nombre: el envío entero, 4104
    await admin('PUT', 'censo', [CENSO[1]]);
    expect(await soap(regFactu([alta({ num: 'C-3' }).xml]))).toContain('Codigo[4104]');
    await admin('PUT', 'censo', [{ nif: NIF, nombre: 'Otra Empresa SL' }, CENSO[1]]);
    const nombre = await soap(regFactu([alta({ num: 'C-3' }).xml]));
    expect(nombre).toContain('Codigo[4104]');
    expect(nombre).toContain('Otra Empresa SL');

    // Mayúsculas, tildes y espacios no cuentan
    await admin('PUT', 'censo', [{ nif: NIF, nombre: 'empresa  de PRUÉBA sl' }, CENSO[1]]);
    await admin('POST', 'reset', {}); // el censo se conserva
    expect(await soap(regFactu([alta({ num: 'C-3' }).xml]))).toContain('<sfR:EstadoEnvio>Correcto</sfR:EstadoEnvio>');
  });

  test('reset no borra el censo; entradas no válidas -> 400; sin JSON -> 415', async () => {
    await admin('PUT', 'censo', CENSO);
    await admin('POST', 'reset', {});
    expect(await (await admin('GET', 'censo')).json()).toEqual(CENSO);
    expect((await admin('PUT', 'censo', [{ nif: '12345678A', nombre: 'X' }])).status).toBe(400);
    expect((await admin('PUT', 'censo', { nif: NIF })).status).toBe(400);
    expect((await fetch(`${base}/_sim/censo`, { method: 'PUT', body: '[]' })).status).toBe(415);
  });
});

describe('reloj simulado', () => {
  test('las fechas se validan contra el reloj simulado', async () => {
    await admin('POST', 'clock', { now: '2026-11-30T12:00:00+01:00', fijo: true });
    expect(await soap(regFactu([alta({ num: 'R-1' }).xml]))).toContain('<sfR:CodigoErrorRegistro>1112</sfR:CodigoErrorRegistro>');
    const r = await soap(regFactu([alta({ num: 'R-1', fecha: '30-11-2026' }).xml]));
    expect(r).toContain('<sfR:EstadoEnvio>Correcto</sfR:EstadoEnvio>');
    expect(r).toContain('<sf:TimestampPresentacion>2026-11-30T12:00:00+01:00</sf:TimestampPresentacion>');
  });

  test('fijo, desplazado y real; entrada no válida -> 400', async () => {
    expect(await (await admin('GET', 'clock')).json()).toMatchObject({ modo: 'fijo', ahora: '2026-12-01T11:00:00.000Z' });
    expect(await (await admin('POST', 'clock', { offsetMs: 86_400_000 })).json()).toMatchObject({ modo: 'desplazado', desfaseMs: 86_400_000 });
    // Sin "fijo", now pone la hora y el reloj sigue corriendo.
    const corriendo = await (await admin('POST', 'clock', { now: '2030-01-01T00:00:00Z' })).json() as { modo: string; ahora: string };
    expect(corriendo.modo).toBe('desplazado');
    await new Promise((r) => setTimeout(r, 30));
    const despues = await (await admin('GET', 'clock')).json() as { ahora: string };
    expect(Date.parse(despues.ahora)).toBeGreaterThan(Date.parse('2030-01-01T00:00:00Z'));
    expect((await admin('POST', 'clock', { now: '2030-01-01T00:00:00Z', fijo: 'si' })).status).toBe(400);
    expect(await (await admin('DELETE', 'clock')).json()).toMatchObject({ modo: 'real' });
    expect((await admin('POST', 'clock', { now: 'mañana' })).status).toBe(400);
    expect((await admin('POST', 'clock', { now: '2026-12-01T10:00:00Z', offsetMs: 1 })).status).toBe(400);
  });
});

describe('informe de conformidad', () => {
  test('un SIF que espera, encadena y calcula bien la huella es apto', async () => {
    const a = alta({ num: 'I-1' });
    await soap(regFactu([a.xml]));
    await admin('POST', 'clock', { now: '2026-12-01T12:01:00+01:00', fijo: true });
    await soap(regFactu([alta({ num: 'I-2', anterior: { num: 'I-1', fecha: '01-12-2026', huella: a.huella } }).xml]));
    const inf = await informe();
    expect(inf.resultado).toBe('apto');
    expect(inf.totales).toMatchObject({ peticiones: 2, registros: 2, correctos: 2 });
    expect(inf.comprobaciones.every((c) => c.nivel === 'ok')).toBe(true);
  });

  test('enviar antes de TiempoEsperaEnvio y una huella mal calculada son fallos', async () => {
    const a = alta({ num: 'I-1' });
    await soap(regFactu([a.xml]));
    await admin('POST', 'clock', { now: '2026-12-01T12:00:30+01:00', fijo: true });
    await soap(regFactu([alta({ num: 'I-2', anterior: { num: 'I-1', fecha: '01-12-2026', huella: a.huella }, huella: 'A'.repeat(64) }).xml]));
    const inf = await informe();
    expect(inf.resultado).toBe('no apto');
    expect(inf.comprobaciones.find((c) => c.id === 'controlFlujo')).toMatchObject({ nivel: 'fallo', total: 1 });
    expect(inf.comprobaciones.find((c) => c.id === 'huella')).toMatchObject({ nivel: 'fallo', total: 1 });

    await admin('POST', 'reset', {});
    expect((await informe()).totales.peticiones).toBe(0);
  });

  test('los códigos inyectados no cuentan; rechazos sin subsanar y reenvíos tras un fallo, sí', async () => {
    await admin('POST', 'faults', { type: 'error', code: 2000 });
    await soap(regFactu([alta({ num: 'F-1' }).xml]));
    expect(await comprobacion('huella')).toMatchObject({ nivel: 'ok' });
    await admin('POST', 'clock', { now: '2026-12-01T12:01:00+01:00', fijo: true });
    await admin('POST', 'faults', { type: 'error', code: 1100 });
    await soap(regFactu([alta({ num: 'F-0' }).xml]));
    expect(await comprobacion('sinSubsanar')).toMatchObject({ nivel: 'ok' }); // rechazo inyectado: no lo tiene que subsanar

    await admin('POST', 'clock', { offsetMs: 0 });
    await admin('POST', 'clock', { now: '2026-12-01T12:05:00+01:00', fijo: true });
    await admin('POST', 'faults', { type: 'http', status: 503 });
    // Encadenado a F-1: el NumSerieFactura de RegistroAnterior es otro registro, no uno de esta petición.
    const b = alta({ num: 'F-2', fecha: '02-12-2026', anterior: { num: 'F-1', fecha: '01-12-2026', huella: alta({ num: 'F-1' }).huella } });
    await soap(regFactu([b.xml]));
    expect(await comprobacion('reenviosTrasFallo')).toMatchObject({ nivel: 'aviso', total: 0 });
    await admin('POST', 'clock', { now: '2026-12-02T12:00:00+01:00', fijo: true });
    await soap(conIncidencia(regFactu([b.xml])));
    const reenvio = await comprobacion('reenviosTrasFallo');
    expect(reenvio).toMatchObject({ nivel: 'ok', total: 1 });
    expect(reenvio.explicacion).toContain('1 con Incidencia=S');

    await admin('POST', 'clock', { now: '2026-12-02T12:05:00+01:00', fijo: true });
    await soap(regFactu([alta({ num: 'F-3', fecha: '01-12-2027' }).xml])); // fecha futura: 1112
    expect(await comprobacion('sinSubsanar')).toMatchObject({ nivel: 'aviso', total: 1 });
    expect(await comprobacion('rechazos')).toMatchObject({ nivel: 'aviso', total: 1 });
  });

  test('versión HTML escapada', async () => {
    await soap('<no-xml');
    const r = await fetch(`${base}/_sim/report?formato=html`);
    expect(r.headers.get('content-type')).toContain('text/html');
    const html = await r.text();
    expect(html).toContain('no apto');
    expect(html).not.toContain('<no-xml');
  });
});
