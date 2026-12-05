import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { crearServidor, RUTA_QR_NOVF, RUTA_REQUERIMIENTO, RUTA_SOAP, RUTA_VALIDACION_NOVF } from '../src/server.js';
import { nodo, parsear, txt, validarDocumento, validarSobre, type Nodo } from '../src/xml.js';
import { certificado, firmar } from './firma-helpers.js';
import { alta, anulacion, consulta, evento, NIF, NS_SUM1, regFactu, requerimiento, suelto } from './helpers.js';

const servidor = crearServidor({ tiempoEspera: 30 });
let base = '';
beforeAll(async () => {
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => servidor.close(() => r())));

const JSON_CT = { 'Content-Type': 'application/json' };
const admin = (metodo: string, ruta: string, cuerpo?: unknown) =>
  fetch(`${base}/_sim/${ruta}`, { method: metodo, headers: JSON_CT, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
const post = async (ruta: string, xml: string) => (await fetch(`${base}${ruta}`, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=UTF-8' }, body: xml })).text();
const informe = async () => (await admin('GET', 'report')).json() as Promise<{
  resultado: string; totales: Record<string, number>; comprobaciones: Array<{ id: string; nivel: string; total: number }>;
  noVerifactu: { requerimientos: { recibidos: number; cerrados: number }; totales: Record<string, number>; firmas: Record<string, number>; enviosTrasCierre: number };
}>;
const c = certificado();
const firmado = (registro: string) => firmar(suelto(registro), c);
/** Altas encadenadas (la primera con PrimerRegistro=S), como las genera un SIF. */
function encadenadas(...nums: string[]): string[] {
  let anterior: { num: string; fecha: string; huella: string } | undefined;
  return nums.map((num) => { const a = alta({ num, anterior }); anterior = { num, fecha: '01-12-2026', huella: a.huella }; return a.xml; });
}

/** Respuesta de RegFactu (VerifactuSOAP o RequerimientoSOAP) leída y validada contra RespuestaSuministro.xsd. */
async function reg(ruta: string, xml: string) {
  const body = await post(ruta, xml);
  const resp = nodo(parsear(body), 'Envelope/Body/RespuestaRegFactuSistemaFacturacion');
  if (resp) expect((await validarSobre(body)).errores).toEqual([]);
  const lineas = ([] as Nodo[]).concat((resp?.RespuestaLinea as Nodo | Nodo[] | undefined) ?? []);
  return { body, resp, lineas, estados: lineas.map((l) => txt(l, 'EstadoRegistro')), codigos: lineas.map((l) => txt(l, 'CodigoErrorRegistro')), descripciones: lineas.map((l) => txt(l, 'DescripcionErrorRegistro')) };
}

beforeEach(async () => {
  await admin('POST', 'reset', {});
  await admin('DELETE', 'requerimientos');
  await admin('POST', 'clock', { now: '2026-12-01T12:00:00+01:00', fijo: true });
});

describe('ValidarQRNoVerifactu', () => {
  const qr = async (q: string) => fetch(`${base}${RUTA_QR_NOVF}?${q}`);

  test('siempre «No contrastable» / 02: igual que el ejemplo de QR v0.5.0 §9.2.2 y la AEAT real', async () => {
    const r = await qr('nif=89890001K&numserie=12345678-G33&fecha=01-09-2024&importe=241.4&formato=json');
    expect(await r.text()).toBe('{"status":"OK","mensaje":"No contrastable","visible":"N","crashlytics":"N","respuesta":{"resultado":"02","nif":"89890001K","numserie":"12345678-G33","fecha":"01-09-2024","importe":"241.40"}}');
    // Aunque la factura exista en el simulador: un SIF NO VERI*FACTU no envía nada.
    await post(RUTA_SOAP, regFactu([alta({ num: 'Q-1' }).xml]));
    expect(await (await qr('nif=89890001K&numserie=Q-1&fecha=01-12-2026&importe=121&formato=json')).json()).toMatchObject({ respuesta: { resultado: '02' } });
  });

  test('mismos errores de parámetros que ValidarQR; HTML con el texto de la AEAT', async () => {
    expect(await (await qr('nif=89890001K&numserie=A&formato=json')).json()).toMatchObject({ status: 'KO', codigo_error: '1003.1004' });
    expect(await (await qr('nif=891K&numserie=A&fecha=01-01-2025&importe=1&formato=json')).json()).toMatchObject({ codigo_error: '2001' });
    const html = await qr('nif=89890001K&numserie=A&fecha=01-01-2025&importe=1');
    expect(html.headers.get('content-type')).toContain('text/html');
    expect(await html.text()).toMatch(/No contrastable[\s\S]*NO es VERI\*FACTU/);
  });
});

describe('RequerimientoSOAP: cabecera', () => {
  test('4122 si la referencia no existe; 4125 sin RemisionRequerimiento; 4127 con RemisionVoluntaria; 4133 no alfanumérica', async () => {
    const a = alta({ num: 'R-1' }).xml;
    expect(await post(RUTA_REQUERIMIENTO, requerimiento([a]))).toContain('Codigo[4122]');
    expect(await post(RUTA_REQUERIMIENTO, requerimiento([a], { ref: 'constructor' }))).toContain('Codigo[4122]'); // no hereda de Object
    expect(await post(RUTA_REQUERIMIENTO, regFactu([a]))).toContain('Codigo[4125]');
    expect(await post(RUTA_REQUERIMIENTO, regFactu([a], NIF, '<sum1:RemisionVoluntaria/>'))).toContain('Codigo[4127]');
    expect(await post(RUTA_REQUERIMIENTO, requerimiento([a], { ref: 'REQ-1' }))).toContain('Codigo[4133]');
    const inf = await informe();
    expect(inf.comprobaciones.find((x) => x.id === 'nvfEnvioRechazado')).toMatchObject({ nivel: 'fallo', total: 5 });
    expect(inf.comprobaciones.find((x) => x.id === 'envioRechazado')).toMatchObject({ total: 0 }); // no se mezcla con VERI*FACTU
  });

  test('VerifactuSOAP rechaza RemisionRequerimiento con 4126; RequerimientoSOAP no tiene consulta', async () => {
    await admin('POST', 'requerimientos', { ref: 'REQ1' });
    expect(await post(RUTA_SOAP, requerimiento([alta({ num: 'R-1' }).xml]))).toContain('Codigo[4126]');
    expect(await post(RUTA_REQUERIMIENTO, consulta('2026', '12'))).toContain('Operación no soportada');
  });
});

describe('RequerimientoSOAP: registros', () => {
  beforeEach(async () => { await admin('POST', 'requerimientos', { ref: 'REQ1' }); });

  test('alta y anulación firmadas: Correcto, CSV, TiempoEsperaEnvio de --wait y la Cabecera de vuelta', async () => {
    const a = alta({ num: 'R-1' });
    const an = anulacion({ num: 'R-0', anterior: { num: 'R-1', fecha: '01-12-2026', huella: a.huella } }); // anula una que la AEAT no tiene: vale
    const r = await reg(RUTA_REQUERIMIENTO, requerimiento([firmado(a.xml), firmado(an.xml)]));
    expect(r.estados).toEqual(['Correcto', 'Correcto']);
    expect(r.descripciones).toEqual([undefined, undefined]);
    expect(txt(r.resp, 'CSV')).toMatch(/^[A-Z0-9]{16}$/);
    expect(txt(r.resp, 'TiempoEsperaEnvio')).toBe('30');
    expect(txt(r.resp, 'Cabecera/RemisionRequerimiento/RefRequerimiento')).toBe('REQ1');
  });

  test('almacén aparte: no llega a /_sim/records ni choca con VERI*FACTU', async () => {
    await post(RUTA_SOAP, regFactu([alta({ num: 'R-1' }).xml]));
    const r = await reg(RUTA_REQUERIMIENTO, requerimiento([firmado(alta({ num: 'R-1' }).xml)]));
    expect(r.estados).toEqual(['Correcto']); // ni 3000 ni 2007: es otra cadena
    expect(await (await admin('GET', 'records')).json()).toHaveLength(1);
    // Reenviar el mismo registro en el requerimiento: cada uno se da de alta como nuevo (SWeb §10)
    expect((await reg(RUTA_REQUERIMIENTO, requerimiento([firmado(alta({ num: 'R-1' }).xml)]))).estados).toEqual(['Correcto']);
    expect(await (await admin('GET', 'requerimientos')).json()).toMatchObject([{ ref: 'REQ1', envios: 2, registros: 2 }]);
  });

  test('errores de negocio admitidos (AceptadoConErrores) salvo los de NIF; la huella sigue siendo 2000', async () => {
    const futura = alta({ num: 'R-2', fecha: '02-12-2026' }); // 1112
    const otroEmisor = alta({ num: 'R-3', emisor: 'B00000034' }); // 1108: identificación del NIF
    const huella = alta({ num: 'R-4', huella: 'A'.repeat(64) });
    const r = await reg(RUTA_REQUERIMIENTO, requerimiento([firmado(futura.xml), firmado(otroEmisor.xml), firmado(huella.xml)]));
    expect(r.estados).toEqual(['AceptadoConErrores', 'Incorrecto', 'AceptadoConErrores']);
    expect(r.codigos).toEqual(['1112', '1108', '2000']);
    expect(txt(r.resp, 'EstadoEnvio')).toBe('ParcialmenteCorrecto');
    const inf = await informe();
    expect(inf.comprobaciones.find((x) => x.id === 'nvfAdmisibles')).toMatchObject({ nivel: 'aviso', total: 1 });
    expect(inf.comprobaciones.find((x) => x.id === 'nvfRechazos')).toMatchObject({ total: 1 });
    expect(inf.comprobaciones.find((x) => x.id === 'nvfHuella')).toMatchObject({ nivel: 'fallo', total: 1 });
  });

  test('firma: diagnóstico [simulador] sin código ni cambio de estado', async () => {
    const [sinFirma, a6, a7] = encadenadas('R-5', 'R-6', 'R-7');
    const r = await reg(RUTA_REQUERIMIENTO, requerimiento([sinFirma, firmado(a6).replace('Servicios', 'Servicioz'), firmado(a7)]));
    expect(r.estados).toEqual(['Correcto', 'Correcto', 'Correcto']);
    expect(r.codigos).toEqual([undefined, undefined, undefined]);
    expect(r.descripciones[0]).toMatch(/^\[simulador\] Firma ausente/);
    expect(r.descripciones[1]).toMatch(/^\[simulador\] Firma no válida: .*DigestValue/);
    expect(r.descripciones[2]).toBeUndefined();
    const inf = await informe();
    expect(inf.resultado).toBe('no apto');
    expect(inf.comprobaciones.find((x) => x.id === 'nvfFirma')).toMatchObject({ nivel: 'fallo', total: 2 });
    expect(inf.noVerifactu.firmas).toEqual({ validas: 1, noValidas: 1, ausentes: 1 });
  });

  test('firmado suelto y metido en el sobre sin repetir su xmlns (lo declara el sobre): sigue siendo válido', async () => {
    const [a1] = encadenadas('R-11');
    const sinXmlns = firmado(a1).replace(/^<sum1:RegistroAlta xmlns:sum1="[^"]+">/, '<sum1:RegistroAlta>');
    const r = await reg(RUTA_REQUERIMIENTO, requerimiento([sinXmlns]));
    expect(r.estados).toEqual(['Correcto']);
    expect(r.descripciones).toEqual([undefined]);
  });

  test('el ejemplo oficial firmado con xades4j, dentro del sobre, sigue siendo válido', async () => {
    const oficial = readFileSync(new URL('fixtures/ejemploRegistro-firmado-epes-xades4j.xml', import.meta.url), 'utf8').replace(/^<\?xml[^>]*\?>/, '');
    await admin('POST', 'clock', { now: '2025-02-04T12:00:00+01:00', fijo: true });
    const r = await reg(RUTA_REQUERIMIENTO, requerimiento([oficial]));
    expect(r.descripciones[0] ?? '').not.toMatch(/Firma/);
  });

  test('varios envíos, FinRequerimiento=S cierra y lo posterior solo se anota (simulado)', async () => {
    const [a8, a9, a10] = encadenadas('R-8', 'R-9', 'R-10').map(firmado);
    await reg(RUTA_REQUERIMIENTO, requerimiento([a8]));
    expect((await informe()).comprobaciones.find((x) => x.id === 'nvfSinCerrar')).toMatchObject({ nivel: 'aviso', total: 1 });
    await reg(RUTA_REQUERIMIENTO, requerimiento([a9], { fin: true }));
    const tarde = await reg(RUTA_REQUERIMIENTO, requerimiento([a10]));
    expect(tarde.estados).toEqual(['Correcto']);
    const inf = await informe();
    expect(inf.resultado).toBe('apto');
    expect(inf.noVerifactu).toMatchObject({ requerimientos: { recibidos: 1, cerrados: 1 }, enviosTrasCierre: 1, totales: { peticiones: 3, registros: 3, correctos: 3 } });
    expect(inf.comprobaciones.find((x) => x.id === 'nvfTrasCierre')).toMatchObject({ nivel: 'aviso', total: 1 });
    const [req] = await (await admin('GET', 'requerimientos')).json() as Array<Record<string, unknown>>;
    expect(req).toMatchObject({ envios: 3, enviosTrasCierre: 1 });
    expect(req.cerrado).toBeTypeOf('string');
    // reset: la referencia se queda (es configuración), lo recibido se borra
    await admin('POST', 'reset', {});
    expect(await (await admin('GET', 'requerimientos')).json()).toMatchObject([{ ref: 'REQ1', envios: 0, registros: 0 }]);
  });

  test('el informe de un SIF solo VERI*FACTU no cambia: sin comprobaciones NO VERI*FACTU', async () => {
    await post(RUTA_SOAP, regFactu([alta({ num: 'V-1' }).xml]));
    const inf = await informe();
    expect(inf.comprobaciones.map((x) => x.id)).toEqual(['controlFlujo', 'huella', 'cadena', 'envioRechazado', 'importes', 'rechazos', 'sinSubsanar', 'duplicados', 'anulacionesInexistentes', 'reenviosTrasFallo']);
    expect(inf.noVerifactu).toMatchObject({ requerimientos: { recibidos: 0, cerrados: 0 }, totales: { peticiones: 0 } });
    expect(inf.totales).toMatchObject({ peticiones: 1, registros: 1 });
  });
});

describe('RequerimientoSOAP: casos de la revisión', () => {
  beforeEach(async () => { await admin('POST', 'requerimientos', { ref: 'REQ1' }); });

  test('un RegistroFactura firmado y comentado antes de uno sin firma no desplaza la firma', async () => {
    const [b1, otro] = encadenadas('B-1', 'B-0');
    const xml = requerimiento([b1]).replace('<sum:RegistroFactura>', `<!--<sum:RegistroFactura>${firmado(otro)}</sum:RegistroFactura>--><sum:RegistroFactura>`);
    const r = await reg(RUTA_REQUERIMIENTO, xml);
    expect(r.estados).toEqual(['Correcto']);
    expect(r.descripciones[0]).toMatch(/^\[simulador\] Firma ausente/);
  });

  test('el mismo registro dos veces en un envío: las dos Correcto, sin 3000, igual que en envíos separados', async () => {
    const [a] = encadenadas('D-1');
    const sinPrevio = anulacion({ num: 'D-1', sinRegistroPrevio: true, anterior: undefined }).xml;
    const r = await reg(RUTA_REQUERIMIENTO, requerimiento([firmado(a), firmado(a)]));
    expect(r.estados).toEqual(['Correcto', 'Correcto']);
    expect(r.body).not.toContain('RegistroDuplicado');
    // Anulación «sin registro previo» de una factura ya recibida en el requerimiento: tampoco 3000.
    const an = await reg(RUTA_REQUERIMIENTO, requerimiento([firmado(a), sinPrevio]));
    expect(an.codigos).not.toContain('3000');
  });

  test('RefRequerimiento vacía: 4125 (simulado; el XSD la admite)', async () => {
    expect(await post(RUTA_REQUERIMIENTO, requerimiento([alta({ num: 'E-1' }).xml], { ref: '' }))).toContain('Codigo[4125]');
  });

  test('GET /_sim/requerimientos da recuentos; ?ref= el detalle', async () => {
    await reg(RUTA_REQUERIMIENTO, requerimiento([firmado(encadenadas('G-1')[0])]));
    expect(await (await admin('GET', 'requerimientos')).json()).toMatchObject([{ ref: 'REQ1', envios: 1, registros: 1 }]);
    const detalle = await (await admin('GET', 'requerimientos?ref=REQ1')).json() as { registros: unknown[] };
    expect(detalle.registros).toHaveLength(1);
    expect(detalle).not.toHaveProperty('cadenas');
    expect((await admin('GET', 'requerimientos?ref=NOEXISTE')).status).toBe(404);
  });
});

describe('ejemplos de examples/', () => {
  const ejemplo = (f: string) => readFileSync(new URL('../examples/' + f, import.meta.url), 'utf8');
  test('requerimiento.xml (sin firma) y registro-noverifactu.xml (ejemplo de la AEAT)', async () => {
    await admin('POST', 'requerimientos', { ref: 'REQ2026001' });
    const r = await reg(RUTA_REQUERIMIENTO, ejemplo('requerimiento.xml'));
    expect(r.estados).toEqual(['Correcto']);
    expect(r.descripciones[0]).toMatch(/Firma ausente/);
    expect(await post(RUTA_VALIDACION_NOVF, ejemplo('registro-noverifactu.xml'))).toContain('<sfVR:EstadoRegistro>Correcto</sfVR:EstadoRegistro>');
  });
});

describe('/_sim/requerimientos', () => {
  test('alta, repetición, errores y borrado', async () => {
    expect((await admin('POST', 'requerimientos', { ref: 'ABC123' })).status).toBe(201);
    expect((await admin('POST', 'requerimientos', { ref: 'ABC123' })).status).toBe(200);
    expect((await admin('POST', 'requerimientos', { ref: 'ABC-123' })).status).toBe(400);
    expect((await admin('POST', 'requerimientos', { ref: 'X'.repeat(19) })).status).toBe(400);
    expect((await admin('POST', 'requerimientos', {})).status).toBe(400);
    await admin('POST', 'requerimientos', { ref: 'OTRO' });
    expect((await admin('DELETE', 'requerimientos?ref=NOEXISTE')).status).toBe(404);
    expect((await admin('DELETE', 'requerimientos?ref=OTRO')).status).toBe(200);
    expect((await (await admin('GET', 'requerimientos')).json() as unknown[]).length).toBe(1);
  });

  test('misma protección que el resto de /_sim/: JSON obligatorio, Origin y Host', async () => {
    const cruda = (ruta: string, cabeceras: Record<string, string>, cuerpo = '') => new Promise<number>((resolve, reject) => {
      const { port } = servidor.address() as AddressInfo;
      const r = request({ host: '127.0.0.1', port, path: ruta, method: 'POST', headers: cabeceras }, (res) => { res.resume(); resolve(res.statusCode!); });
      r.on('error', reject);
      r.end(cuerpo);
    });
    expect(await cruda('/_sim/requerimientos', { 'Content-Type': 'text/plain' }, '{"ref":"A"}')).toBe(415);
    expect(await cruda('/_sim/requerimientos', { 'Content-Type': 'application/json', Origin: 'http://attacker.example' }, '{"ref":"A"}')).toBe(403);
    expect(await cruda('/_sim/requerimientos', { 'Content-Type': 'application/json', Host: 'attacker.example' }, '{"ref":"A"}')).toBe(403);
    expect(await cruda('/_sim/eventos/verificar', { 'Content-Type': 'text/plain' }, '<x/>')).toBe(415);
    expect(await cruda('/_sim/eventos/verificar', { 'Content-Type': 'application/xml', Origin: 'http://attacker.example' }, '<x/>')).toBe(403);
  });
});

describe('ValRegistroNoVF', () => {
  const oficial = readFileSync(new URL('fixtures/ejemploRegistro-firmado-epes-xades4j.xml', import.meta.url), 'utf8');
  const sinFirma = oficial.replace(/<ds:Signature[\s\S]*<\/ds:Signature>/, '');
  async function validar(xml: string) {
    const body = await post(RUTA_VALIDACION_NOVF, xml);
    const soap = body.includes('Envelope');
    const resp = soap ? nodo(parsear(body), 'Envelope/Body/RespuestaValContenidoFactuSistemaFacturacion') : nodo(parsear(body), 'RespuestaValContenidoFactuSistemaFacturacion');
    if (!soap) expect((await validarDocumento(body, 'respuestaValidacion')).errores).toEqual([]);
    return { body, soap, resp };
  }

  test('registro del ejemplo oficial (doc. 0.2 §8.1.1.1), con o sin firma: Correcto y nada guardado', async () => {
    for (const xml of [sinFirma, oficial]) {
      const r = await validar(xml);
      expect(r.soap).toBe(false);
      expect(txt(r.resp, 'RespuestaValidacion/EstadoRegistro')).toBe('Correcto');
      expect(txt(r.resp, 'RespuestaValidacion/IDFactura/NumSerieFactura')).toBe('12345678-G66');
      expect(txt(r.resp, 'RespuestaValidacion/Operacion/TipoOperacion')).toBe('Alta');
    }
    expect(await (await admin('GET', 'records')).json()).toEqual([]);
  });

  test('huella incorrecta: AceptadoConErrores 2000; anulación sin registro previo: Correcto', async () => {
    const r = await validar(sinFirma.replace('FF954378B64ED331', 'AF954378B64ED331'));
    expect(txt(r.resp, 'RespuestaValidacion/EstadoRegistro')).toBe('AceptadoConErrores');
    expect(txt(r.resp, 'RespuestaValidacion/CodigoErrorRegistro')).toBe('2000');
    const an = await validar(suelto(anulacion({ num: 'X-1' }).xml));
    expect(txt(an.resp, 'RespuestaValidacion/EstadoRegistro')).toBe('Correcto');
  });

  test('fuera del XSD: DescripcionErrorFormatoXML con el formato del doc. 0.2; DOCTYPE: 4103; en sobre SOAP responde en sobre', async () => {
    const r = await validar(sinFirma.replace(/<sum1:IDVersion>1.0<\/sum1:IDVersion>/, ''));
    expect(txt(r.resp, 'DescripcionErrorFormatoXML')).toMatch(/^Código\[4102\]\. El XML no cumple el esquema/);
    expect(txt((await validar('<!DOCTYPE x><x/>')).resp, 'DescripcionErrorFormatoXML')).toMatch(/^Código\[4103\]/);
    const soap = await validar(`<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>${sinFirma.replace(/^<\?xml[^>]*\?>/, '')}</soapenv:Body></soapenv:Envelope>`);
    expect(soap.soap).toBe(true);
    expect(txt(soap.resp, 'RespuestaValidacion/EstadoRegistro')).toBe('Correcto');
    // Comentario, instrucción y espacios antes del registro en Body: se saltan (antes daba un 4102 falso).
    const comentado = await validar(`<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sum1="${NS_SUM1}"><soapenv:Body>
 <!-- registro --> <?pi x?>${sinFirma.replace(/^<?xml[^>]*?>/, '').replace(/ xmlns:sum1="[^"]+"/, '')}</soapenv:Body></soapenv:Envelope>`);
    expect(txt(comentado.resp, 'RespuestaValidacion/EstadoRegistro')).toBe('Correcto');
  });
});

describe('/_sim/eventos/verificar por HTTP', () => {
  test('lote correcto, y 400 si no se puede leer', async () => {
    const e = firmar(evento({ tipo: '10', fecha: '2026-12-01T10:00:00+01:00' }).xml, c, { dentro: 'Evento' });
    const r = await fetch(`${base}/_sim/eventos/verificar`, { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: e });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ simulado: true, resultado: 'correcto', eventos: 1 });
    const mal = await fetch(`${base}/_sim/eventos/verificar`, { method: 'POST', headers: { 'Content-Type': 'text/xml' }, body: '<!DOCTYPE x><x/>' });
    expect(mal.status).toBe(400);
  });
});
