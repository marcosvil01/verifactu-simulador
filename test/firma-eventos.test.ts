import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { verificarEventos, type ResultadoEventos } from '../src/eventos.js';
import { verificarFirma } from '../src/firma.js';
import { cadenaHuella, camposEvento } from '../src/hash.js';
import { certificado, firmar } from './firma-helpers.js';
import { alta, evento, NIF, suelto } from './helpers.js';

const c = certificado();
const fecha = '2026-12-01T10:00:00+01:00';

describe('firma XAdES-EPES (especificación de firma v0.1.5)', () => {
  test('ejemplo oficial de la AEAT firmado con xades4j: válido en la fecha del registro', () => {
    const oficial = readFileSync(new URL('fixtures/ejemploRegistro-firmado-epes-xades4j.xml', import.meta.url), 'utf8');
    const d = verificarFirma(oficial, { nifs: ['89890001K'], fecha: '2025-02-03T14:30:00+01:00' });
    expect(d.problemas).toEqual([]);
    expect(d).toMatchObject({ estado: 'valida', avisos: [] });
    // Su certificado caducó el 19-04-2026: la especificación (§3) mira la fecha del registro, no la de hoy.
    expect(verificarFirma(oficial, { nifs: ['89890001K'], fecha: '2026-12-01T10:00:00+01:00' }).problemas.join()).toMatch(/no estaba en vigor en la fecha del registro/);
  });

  test('registro firmado con una clave de prueba: válido; alterado: no válido; sin firma: ausente', () => {
    const firmado = firmar(suelto(alta({ num: 'F-1' }).xml), c);
    expect(verificarFirma(firmado, { nifs: [NIF], fecha })).toEqual({ estado: 'valida', problemas: [], avisos: [] });
    const alterado = verificarFirma(firmado.replace('Servicios', 'Servicioz'), { nifs: [NIF], fecha });
    expect(alterado.estado).toBe('no valida');
    expect(alterado.problemas.join()).toMatch(/DigestValue/);
    expect(verificarFirma(suelto(alta({ num: 'F-1' }).xml), { nifs: [NIF], fecha }).estado).toBe('ausente');
  });

  test('SignatureValue alterado, sin política (BES), certificado caducado o de otro NIF', () => {
    const firmado = firmar(suelto(alta({ num: 'F-2' }).xml), c);
    const valor = /<ds:SignatureValue>([^<]{10})/.exec(firmado)![1];
    expect(verificarFirma(firmado.replace(valor, valor.split('').reverse().join('')), { nifs: [NIF], fecha }).problemas.join()).toMatch(/Firma criptográfica no válida/);
    expect(verificarFirma(firmar(suelto(alta({ num: 'F-2' }).xml), c, { sinPolitica: true }), { nifs: [NIF], fecha }).problemas.join()).toMatch(/XAdES-BES/);
    const caducado = certificado({ desde: '2020-01-01', hasta: '2025-01-01' });
    expect(verificarFirma(firmar(suelto(alta({ num: 'F-2' }).xml), caducado), { nifs: [NIF], fecha }).problemas.join()).toMatch(/no estaba en vigor en la fecha del registro/);
    // Otro NIF: puede ser un apoderado (no se comprueba); es un aviso, la firma sigue siendo válida.
    const otro = verificarFirma(firmar(suelto(alta({ num: 'F-2' }).xml), certificado({ nif: '12345678Z' })), { nifs: [NIF], fecha });
    expect(otro.estado).toBe('valida');
    expect(otro.avisos.join()).toMatch(/no lleva el NIF 89890001K/);
  });

  test('firma de otro certificado en SigningCertificate o en un nodo que no es el registro', () => {
    const firmado = firmar(suelto(alta({ num: 'F-3' }).xml), c);
    const ajeno = certificado().cert.raw.toString('base64');
    const conOtroCert = firmado.replace(/<ds:X509Certificate>[^<]+</, `<ds:X509Certificate>${ajeno}<`);
    expect(verificarFirma(conOtroCert, { nifs: [NIF], fecha }).estado).toBe('no valida');
    // §6: la firma va en RegistroAlta/Signature, no dentro de otro nodo.
    const enOtroSitio = firmar(suelto(alta({ num: 'F-3' }).xml), c, { dentro: 'IDFactura' });
    expect(verificarFirma(enOtroSitio, { nifs: [NIF], fecha }).problemas.join()).toMatch(/no está donde dice la especificación/);
  });
});

describe('huella de evento (especificación de huella v0.1.2 §3.c)', () => {
  test('orden de campos, NIF dos veces y ID vacío si se informa NIF', () => {
    expect(cadenaHuella(camposEvento({
      NIFProductor: '89890001K', IdSistemaInformatico: '77', Version: '1.0', NumeroInstalacion: ' 383 ', NIFObligado: 'B00000034',
      TipoEvento: '10', HuellaEventoAnterior: undefined, FechaHoraHusoGenEvento: '2026-12-01T10:00:00+01:00',
    }))).toBe('NIF=89890001K&ID=&IdSistemaInformatico=77&Version=1.0&NumeroInstalacion=383&NIF=B00000034&TipoEvento=10&HuellaEvento=&FechaHoraHusoGenEvento=2026-12-01T10:00:00+01:00');
  });
});

describe('comprobador de eventos (/_sim/eventos/verificar, simulado)', () => {
  /** Cadena firmada de eventos en las horas indicadas (desde las 10:00) con sus tipos. */
  function cadena(tipos: Array<[string, number]>): string[] {
    const xmls: string[] = [];
    let anterior: { tipo: string; fecha: string; huella: string } | undefined;
    for (const [tipo, horas] of tipos) {
      const f = new Date(Date.parse('2026-12-01T10:00:00+01:00') + horas * 3600_000).toISOString().replace('.000Z', '+00:00');
      const e = evento({ tipo, fecha: f, anterior });
      xmls.push(firmar(e.xml, c, { dentro: 'Evento' }));
      anterior = { tipo, fecha: f, huella: e.huella };
    }
    return xmls;
  }
  const lote = (eventos: string[]) => `<?xml version="1.0" encoding="UTF-8"?><Exportacion>${eventos.join('')}</Exportacion>`;
  const verificar = async (xml: string) => (await verificarEventos(xml)) as ResultadoEventos;

  test('cadena correcta y firmada con resumen final', async () => {
    const r = await verificar(lote(cadena([['01', 0], ['90', 1], ['10', 2]])));
    expect(r.problemas).toEqual([]);
    expect(r).toMatchObject({ simulado: true, resultado: 'correcto', eventos: 3, firmas: { validas: 3, noValidas: 0, ausentes: 0 }, avisos: [] });
  });

  test('un evento suelto también vale', async () => {
    const [e] = cadena([['10', 0]]);
    expect((await verificar(e)).resultado).toBe('correcto');
  });

  test('huella alterada, cadena rota, firma ausente', async () => {
    const [e1, e2] = cadena([['01', 0], ['10', 1]]);
    const otra = evento({ tipo: '10', fecha: '2026-12-01T11:00:00+01:00', anterior: { tipo: '01', fecha: '2026-12-01T09:00:00+01:00', huella: 'A'.repeat(64) } });
    const r = await verificar(lote([e1, firmar(otra.xml, c, { dentro: 'Evento' })]));
    expect(r.problemas.map((p) => p.tipo)).toEqual(['cadena']);

    const malHuella = firmar(evento({ tipo: '01', fecha: '2026-12-01T10:00:00+01:00', huella: 'B'.repeat(64) }).xml, c, { dentro: 'Evento' });
    expect((await verificar(lote([malHuella, e2]))).problemas.map((p) => p.tipo)).toContain('huella');

    const sinFirma = await verificar(lote([evento({ tipo: '10', fecha: '2026-12-01T10:00:00+01:00' }).xml]));
    expect(sinFirma.firmas.ausentes).toBe(1);
    expect(sinFirma.problemas.map((p) => p.tipo)).toEqual(expect.arrayContaining(['xsd', 'firma'])); // ds:Signature es obligatoria en EventosSIF.xsd
  });

  test('más de 6 h sin resumen y lote que no termina en resumen', async () => {
    const r = await verificar(lote(cadena([['01', 0], ['90', 3], ['90', 7], ['10', 8], ['90', 20]])));
    expect(r.problemas.filter((p) => p.tipo === 'resumen')).toHaveLength(1);
    expect(r.avisos.map((a) => a.tipo)).toEqual(['resumen']);
    // Tras un resumen el sistema pudo apagarse: 12 h sin eventos no cuentan como funcionamiento.
    expect((await verificar(lote(cadena([['01', 0], ['10', 5], ['90', 17], ['10', 18]])))).resultado).toBe('correcto');
  });

  test('entradas que no se pueden leer', async () => {
    expect(await verificarEventos('')).toMatch(/vacío/);
    expect(await verificarEventos('<!DOCTYPE x [<!ENTITY a "b">]><x/>')).toMatch(/DOCTYPE/);
    expect(await verificarEventos('<x><y></x>')).toMatch(/mal formado/);
    expect(await verificarEventos('<x/>')).toMatch(/ningún RegistroEvento/);
  });
});

describe('lotes patológicos de eventos (revisión)', () => {
  const tiempo = async (xml: string) => { const t = performance.now(); const r = await verificarEventos(xml); return { r, ms: performance.now() - t }; };

  test('1 MB de <RegistroEvento/> o de comentarios con <RegistroEvento>: una pasada lineal, menos de 1 s', async () => {
    const autocerrados = await tiempo(`<a>${'<RegistroEvento/>'.repeat(60000)}</a>`);
    expect(autocerrados.r).toBe('Como mucho 10000 eventos por lote.');
    expect(autocerrados.ms).toBeLessThan(1000);
    const comentarios = await tiempo(`<a>${'<!--<RegistroEvento>-->'.repeat(45000)}</a>`);
    expect(comentarios.r).toBe('No hay ningún RegistroEvento.');
    expect(comentarios.ms).toBeLessThan(1000);
  });

  test('un RegistroEvento comentado no cuenta', async () => {
    const e = firmar(evento({ tipo: '10', fecha }).xml, c, { dentro: 'Evento' });
    const r = await verificarEventos(`<lote><!--${evento({ tipo: '10', fecha }).xml}-->${e}</lote>`) as ResultadoEventos;
    expect(r).toMatchObject({ resultado: 'correcto', eventos: 1 });
  });
});
