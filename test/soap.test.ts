import { beforeEach, describe, expect, test } from 'vitest';
import { procesarSoap } from '../src/soap.js';
import { Store } from '../src/store.js';
import { parsear, txt, nodo, validarSobre, type Nodo } from '../src/xml.js';
import { alta, anulacion, consulta, NIF, regFactu } from './helpers.js';

let store: Store;
beforeEach(() => { store = new Store(); });

async function enviar(xml: string, forzar?: number) {
  const r = await procesarSoap(xml, store, { tiempoEspera: 60, forzar: () => forzar });
  if (r.status === 200) await esperarXsdValido(r.body); // toda respuesta 200 debe validar contra los XSD de respuesta
  const doc = parsear(r.body);
  const resp = nodo(doc, 'Envelope/Body/RespuestaRegFactuSistemaFacturacion');
  const lineas = ([] as Nodo[]).concat((resp?.RespuestaLinea as Nodo | Nodo[] | undefined) ?? []);
  return { ...r, doc, resp, lineas, codigos: lineas.map((l) => txt(l, 'CodigoErrorRegistro')), estados: lineas.map((l) => txt(l, 'EstadoRegistro')) };
}

/** Toda respuesta correcta del simulador debe validar contra los XSD oficiales de respuesta. */
async function esperarXsdValido(body: string) {
  const v = await validarSobre(body);
  expect(v.errores).toEqual([]);
  expect(v.valido).toBe(true);
}

describe('RegFactuSistemaFacturacion', () => {
  test('primer alta correcta: CSV, estado Correcto y respuesta válida contra RespuestaSuministro.xsd', async () => {
    const r = await enviar(regFactu([alta({ num: 'A-1' }).xml]));
    expect(r.status).toBe(200);
    expect(txt(r.resp, 'EstadoEnvio')).toBe('Correcto');
    expect(txt(r.resp, 'TiempoEsperaEnvio')).toBe('60');
    expect(txt(r.resp, 'CSV')).toMatch(/^[A-Z0-9]{16}$/);
    expect(r.estados).toEqual(['Correcto']);
    await esperarXsdValido(r.body);
  });

  test('cadena correcta de alta + alta + anulación', async () => {
    const a1 = alta({ num: 'A-1' });
    const a2 = alta({ num: 'A-2', anterior: { num: 'A-1', fecha: '01-12-2026', huella: a1.huella }, ts: '2026-12-01T10:05:00+01:00' });
    const an = anulacion({ num: 'A-1', anterior: { num: 'A-2', fecha: '01-12-2026', huella: a2.huella } });
    const r = await enviar(regFactu([a1.xml, a2.xml, an.xml]));
    expect(r.estados).toEqual(['Correcto', 'Correcto', 'Correcto']);
    expect(store.datos.registros[`${NIF}|A-1|01-12-2026`].estado).toBe('Anulado');
    await esperarXsdValido(r.body);
  });

  test('huella mal calculada: AceptadoConErrores 2000 (spec huella §7) y ParcialmenteCorrecto', async () => {
    const r = await enviar(regFactu([alta({ num: 'A-1', huella: 'A'.repeat(64) }).xml]));
    expect(r.estados).toEqual(['AceptadoConErrores']);
    expect(r.codigos).toEqual(['2000']);
    expect(txt(r.lineas[0], 'DescripcionErrorRegistro')).toContain('El cálculo de la huella suministrada es incorrecta.');
    expect(txt(r.resp, 'EstadoEnvio')).toBe('ParcialmenteCorrecto');
    expect(store.datos.registros[`${NIF}|A-1|01-12-2026`].estado).toBe('AceptadoConErrores');
    await esperarXsdValido(r.body);
  });

  test('encadenamiento: PrimerRegistro=S con registros previos -> 2007', async () => {
    await enviar(regFactu([alta({ num: 'A-1' }).xml]));
    const r = await enviar(regFactu([alta({ num: 'A-2' }).xml]));
    expect(r.codigos).toEqual(['2007']);
  });

  test('encadenamiento: RegistroAnterior que no es el último recibido -> 2003 (simulado)', async () => {
    const a1 = alta({ num: 'A-1' });
    const a2 = alta({ num: 'A-2', anterior: { num: 'A-1', fecha: '01-12-2026', huella: a1.huella } });
    await enviar(regFactu([a1.xml, a2.xml]));
    const r = await enviar(regFactu([alta({ num: 'A-3', anterior: { num: 'A-1', fecha: '01-12-2026', huella: a1.huella } }).xml]));
    expect(r.estados).toEqual(['AceptadoConErrores']);
    expect(r.codigos).toEqual(['2003']);
    expect(txt(r.lineas[0], 'DescripcionErrorRegistro')).toContain(`NumSerieFactura=A-2`);
  });

  test('encadenamiento: huella anterior con formato incorrecto -> 2002 / 2003', async () => {
    const corta = await enviar(regFactu([alta({ num: 'A-1', anterior: { num: 'X', fecha: '01-12-2026', huella: 'ABC' } }).xml]));
    expect(corta.codigos).toEqual(['2002']);
    const minus = await enviar(regFactu([alta({ num: 'A-2', anterior: { num: 'X', fecha: '01-12-2026', huella: 'a'.repeat(64) } }).xml]));
    expect(minus.codigos).toEqual(['2003']);
  });

  test('alta duplicada -> Incorrecto 3000 con RegistroDuplicado; sin CSV si todo se rechaza', async () => {
    const a1 = alta({ num: 'A-1' });
    await enviar(regFactu([a1.xml]));
    const r = await enviar(regFactu([a1.xml]));
    expect(r.estados).toEqual(['Incorrecto']);
    expect(r.codigos).toEqual(['3000']);
    expect(txt(r.lineas[0], 'RegistroDuplicado/EstadoRegistroDuplicado')).toBe('Correcta');
    expect(txt(r.resp, 'EstadoEnvio')).toBe('Incorrecto');
    expect(txt(r.resp, 'CSV')).toBeUndefined();
    await esperarXsdValido(r.body);
  });

  test('subsanación: exige registro previo (3002) y lo sustituye si existe', async () => {
    const sinPrevio = await enviar(regFactu([alta({ num: 'S-1', subsanacion: 'S' }).xml]));
    expect(sinPrevio.codigos).toEqual(['3002']);
    await enviar(regFactu([alta({ num: 'S-2', ts: '2026-12-01T09:00:00+01:00' }).xml]));
    const ok = await enviar(regFactu([alta({ num: 'S-2', subsanacion: 'S', importe: '121.00' }).xml]));
    expect(ok.estados[0]).not.toBe('Incorrecto');
  });

  test('anulación de un registro inexistente -> 3002; SinRegistroPrevio=S lo admite', async () => {
    const r = await enviar(regFactu([anulacion({ num: 'NO-EXISTE' }).xml]));
    expect(r.codigos).toEqual(['3002']);
    const sin = await enviar(regFactu([anulacion({ num: 'NO-EXISTE-2', sinRegistroPrevio: true }).xml]));
    expect(sin.estados[0]).not.toBe('Incorrecto');
    await esperarXsdValido(sin.body);
  });

  test('rechazos de negocio con código oficial', async () => {
    const casos: [string, string][] = [
      [alta({ num: 'B-1', emisor: 'B00000034' }).xml, '1108'],
      [alta({ num: 'B=2' }).xml, '1130'],
      [alta({ num: 'B-3', fecha: '31-02-2026' }).xml, '1105'],
      [alta({ num: 'B-4', fecha: '01-01-2099' }).xml, '1112'],
      [alta({ num: 'B-5', fecha: '27-10-2024' }).xml, '1152'],
      [alta({ num: 'B-6', tipo: 'R1' }).xml, '1114'],
      [alta({ num: 'B-7', tipo: 'F2' }).xml.replace('</sum1:DescripcionOperacion>', '</sum1:DescripcionOperacion><sum1:Destinatarios><sum1:IDDestinatario><sum1:NombreRazon>X</sum1:NombreRazon><sum1:NIF>B00000034</sum1:NIF></sum1:IDDestinatario></sum1:Destinatarios>'), '1190'],
      [alta({ num: 'B-8', rechazoPrevio: 'X' }).xml, '1153'],
    ];
    const r = await enviar(regFactu(casos.map((c) => c[0])));
    expect(r.codigos).toEqual(casos.map((c) => c[1]));
    expect(r.estados.every((e) => e === 'Incorrecto')).toBe(true);
  });

  test('ImporteTotal y CuotaTotal que no cuadran con el desglose (> 10 €) -> 2005 / 2006', async () => {
    expect((await enviar(regFactu([alta({ num: 'T-1', importe: '200.00' }).xml]))).codigos).toEqual(['2005']);
    store = new Store();
    expect((await enviar(regFactu([alta({ num: 'T-2', cuota: '35.00' }).xml]))).codigos).toEqual(['2006']);
    store = new Store();
    expect((await enviar(regFactu([alta({ num: 'T-3', importe: '130.00' }).xml]))).codigos).toEqual([undefined]); // dentro del margen de 10 €
  });

  test('envío parcial: correcto + incorrecto -> ParcialmenteCorrecto', async () => {
    const r = await enviar(regFactu([alta({ num: 'P-1' }).xml, anulacion({ num: 'P-NO' }).xml]));
    expect(txt(r.resp, 'EstadoEnvio')).toBe('ParcialmenteCorrecto');
    expect(r.estados).toEqual(['Correcto', 'Incorrecto']);
  });
});

describe('validación estructural (SOAP Fault)', () => {
  test('XML que no cumple el XSD -> Fault 4102', async () => {
    const r = await procesarSoap(regFactu([alta({ num: 'X-1' }).xml.replace(/<sum1:TipoFactura>F1<\/sum1:TipoFactura>/, '')]), store, { tiempoEspera: 60 });
    expect(r.status).toBe(500);
    expect(r.body).toContain('<faultcode>env:Client</faultcode>');
    expect(r.body).toContain('Codigo[4102]');
    expect(Object.keys(store.datos.registros)).toHaveLength(0);
  });

  test('XML mal formado -> Fault 4103; vacío -> 4138', async () => {
    expect((await procesarSoap('<a><b></a>', store, { tiempoEspera: 60 })).body).toContain('Codigo[4103]');
    expect((await procesarSoap('', store, { tiempoEspera: 60 })).body).toContain('Codigo[4138]');
  });

  test('más de 1000 registros -> Fault (maxOccurs del XSD)', async () => {
    const r = await procesarSoap(regFactu(Array.from({ length: 1001 }, (_, i) => alta({ num: `M-${i}` }).xml)), store, { tiempoEspera: 60 });
    expect(r.body).toContain('Codigo[4102]');
  });
});

describe('ConsultaFactuSistemaFacturacion', () => {
  test('devuelve los registros del periodo y valida contra RespuestaConsultaLR.xsd', async () => {
    const a1 = alta({ num: 'C-1' });
    await enviar(regFactu([a1.xml, alta({ num: 'C-2', anterior: { num: 'C-1', fecha: '01-12-2026', huella: a1.huella } }).xml]));
    const r = await procesarSoap(consulta('2026', '12'), store, { tiempoEspera: 60 });
    expect(r.status).toBe(200);
    await esperarXsdValido(r.body);
    const resp = nodo(parsear(r.body), 'Envelope/Body/RespuestaConsultaFactuSistemaFacturacion');
    expect(txt(resp, 'ResultadoConsulta')).toBe('ConDatos');
    expect(resp?.RegistroRespuestaConsultaFactuSistemaFacturacion).toHaveLength(2);

    const vacia = await procesarSoap(consulta('2026', '11'), store, { tiempoEspera: 60 });
    expect(vacia.body).toContain('SinDatos');
    await esperarXsdValido(vacia.body);
  });
});

test('persistencia: con fichero de datos el estado sobrevive a un reinicio', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const fichero = join(mkdtempSync(join(tmpdir(), 'vf-sim-')), 'datos.json');
  store = new Store(fichero);
  const a1 = alta({ num: 'D-1' });
  await enviar(regFactu([a1.xml]));
  store = new Store(fichero);
  expect(store.datos.registros[`${NIF}|D-1|01-12-2026`].estado).toBe('Correcto');
  expect((await enviar(regFactu([a1.xml]))).codigos).toEqual(['3000']);
});

describe('error forzado', () => {
  test('código de rechazo forzado marca las líneas como Incorrecto y no las registra', async () => {
    const r = await enviar(regFactu([alta({ num: 'F-1' }).xml]), 1100);
    expect(r.estados).toEqual(['Incorrecto']);
    expect(r.codigos).toEqual(['1100']);
    expect(Object.keys(store.datos.registros)).toHaveLength(0);
    await esperarXsdValido(r.body);
  });

  test('código de envío forzado devuelve SOAP Fault', async () => {
    const r = await procesarSoap(regFactu([alta({ num: 'F-2' }).xml]), store, { tiempoEspera: 60, forzar: () => 4104 });
    expect(r.body).toContain('Codigo[4104]');
  });
});

describe('revisión: errores sintácticos por registro (Validaciones §3.1 punto 2)', () => {
  test('un valor que no cumple el XSD rechaza solo ese registro con 1100 y el nombre del campo', async () => {
    const r = await enviar(regFactu([alta({ num: 'V-1' }).xml, alta({ num: 'V-2', importe: '121.001' }).xml]));
    expect(r.status).toBe(200);
    expect(r.estados).toEqual(['Correcto', 'Incorrecto']);
    expect(r.codigos).toEqual([undefined, '1100']);
    expect(txt(r.lineas[1], 'DescripcionErrorRegistro')).toBe('Valor o tipo incorrecto del campo: ImporteTotal');
    expect(txt(r.resp, 'EstadoEnvio')).toBe('ParcialmenteCorrecto');
    expect(store.datos.registros[`${NIF}|V-1|01-12-2026`]).toBeDefined();
    expect(store.datos.registros[`${NIF}|V-2|01-12-2026`]).toBeUndefined();
  });

  test('un RegistroFactura comentado antes de los reales no mueve el 1100 a otra línea', async () => {
    const xml = regFactu([alta({ num: 'V-3' }).xml, alta({ num: 'V-4', importe: '121.001' }).xml])
      .replace('<sum:RegistroFactura>', `<!--<sum:RegistroFactura>${alta({ num: 'V-0' }).xml}</sum:RegistroFactura>--><sum:RegistroFactura>`);
    const r = await enviar(xml);
    expect(r.estados).toEqual(['Correcto', 'Incorrecto']);
    expect(r.codigos).toEqual([undefined, '1100']);
    expect(txt(r.lineas[1], 'DescripcionErrorRegistro')).toBe('Valor o tipo incorrecto del campo: ImporteTotal');
  });

  test('un valor incorrecto en la Cabecera sigue rechazando el envío completo (4102)', async () => {
    const r = await procesarSoap(regFactu([alta({ num: 'V-3' }).xml]).replace('<sum1:NIF>89890001K</sum1:NIF></sum1:ObligadoEmision>', '<sum1:NIF>8989</sum1:NIF></sum1:ObligadoEmision>'), store, { tiempoEspera: 60 });
    expect(r.status).toBe(500);
    expect(r.body).toContain('Codigo[4102]');
  });

  test('un valor incorrecto en IDFactura rechaza el envío (4102): no cabe en una respuesta válida', async () => {
    const malo = alta({ num: 'V-5' }).xml.replace('<sum1:FechaExpedicionFactura>01-12-2026<', '<sum1:FechaExpedicionFactura>2026-12-99<');
    expect(malo).toContain('2026-12-99');
    const r = await procesarSoap(regFactu([alta({ num: 'V-4' }).xml, malo]), store, { tiempoEspera: 60 });
    expect(r.status).toBe(500);
    expect(r.body).toContain('Codigo[4102]');
    expect(store.datos.registros[`${NIF}|V-4|01-12-2026`]).toBeUndefined();
  });
});

describe('revisión: XML hostil o con referencias de carácter', () => {
  test('DOCTYPE -> 4103 (también si el sobre es válido)', async () => {
    const env = regFactu([alta({ num: 'D-1' }).xml]).replace('<?xml version="1.0" encoding="UTF-8"?>', '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE x SYSTEM "http://example.invalid/x.dtd">');
    const r = await procesarSoap(env, store, { tiempoEspera: 60 });
    expect(r.status).toBe(500);
    expect(r.body).toContain('Codigo[4103]');
    const bomba = '<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;">]><l>&b;</l>';
    expect((await procesarSoap(bomba, store, { tiempoEspera: 60 })).body).toContain('Codigo[4103]');
  });

  test('carácter de control -> 4103', async () => {
    const r = await procesarSoap(regFactu([alta({ num: 'C\u0001' }).xml]), store, { tiempoEspera: 60 });
    expect(r.body).toContain('Codigo[4103]');
  });

  test('referencias numéricas de carácter se decodifican antes de calcular la huella', async () => {
    const xml = alta({ num: 'N-1 A' }).xml.replace('<sum1:NumSerieFactura>N-1 A<', '<sum1:NumSerieFactura>N&#45;1&#x20;A<');
    const r = await enviar(regFactu([xml]));
    expect(r.estados).toEqual(['Correcto']);
    expect(store.datos.registros[`${NIF}|N-1 A|01-12-2026`]).toBeDefined();
  });
});

describe('revisión: 2007 solo con registros aceptados', () => {
  test('un primer registro rechazado no provoca 2007 en el siguiente PrimerRegistro=S', async () => {
    expect((await enviar(regFactu([alta({ num: 'P-1' }).xml]), 1100)).estados).toEqual(['Incorrecto']);
    const r = await enviar(regFactu([alta({ num: 'P-2' }).xml]));
    expect(r.estados).toEqual(['Correcto']);
  });
});

describe('revisión: validaciones baratas con condición publicada', () => {
  const tras = (xml: string, extra: string) => xml.replace('</sum1:DescripcionOperacion>', `</sum1:DescripcionOperacion>${extra}`);
  const tercero = (nif: string) => `<sum1:Tercero><sum1:NombreRazon>Tercero SL</sum1:NombreRazon><sum1:NIF>${nif}</sum1:NIF></sum1:Tercero>`;
  test.each([
    ['1138', tras(alta({ num: 'L-1' }).xml, '<sum1:Macrodato>S</sum1:Macrodato>')],
    ['1139', alta({ num: 'L-2', importe: '100000000.00' }).xml],
    ['1150', alta({ num: 'L-3', tipo: 'F2' }).xml.replace('<sum1:BaseImponibleOimporteNoSujeto>100.00<', '<sum1:BaseImponibleOimporteNoSujeto>3000.00<')],
    ['1155', tras(alta({ num: 'L-4' }).xml, tercero('B00000034'))],
    ['1159', tras(alta({ num: 'L-5' }).xml, `<sum1:EmitidaPorTerceroODestinatario>D</sum1:EmitidaPorTerceroODestinatario>${tercero('B00000034')}`)],
    ['1186', tras(alta({ num: 'L-6' }).xml, '<sum1:EmitidaPorTerceroODestinatario>T</sum1:EmitidaPorTerceroODestinatario>')],
    ['1158', tras(alta({ num: 'L-7', tipo: 'F2' }).xml, '<sum1:EmitidaPorTerceroODestinatario>D</sum1:EmitidaPorTerceroODestinatario>')],
    ['1188', tras(alta({ num: 'L-8' }).xml, `<sum1:EmitidaPorTerceroODestinatario>T</sum1:EmitidaPorTerceroODestinatario>${tercero(NIF)}`)],
    ['1185', tras(alta({ num: 'L-9' }).xml, '<sum1:FacturaSinIdentifDestinatarioArt61d>S</sum1:FacturaSinIdentifDestinatarioArt61d>')],
    ['1183', tras(alta({ num: 'L-10', tipo: 'F2' }).xml, '<sum1:FacturaSimplificadaArt7273>S</sum1:FacturaSimplificadaArt7273>')],
  ])('%s', async (codigo, xml) => {
    const r = await enviar(regFactu([xml]));
    expect(r.codigos).toEqual([codigo]);
    expect(r.estados).toEqual(['Incorrecto']);
  });

  test('F2 hasta 3.000 € + 10 € de margen se admite; con acuerdo de facturación no se comprueba', async () => {
    const f2 = (num: string, base: string) => alta({ num, tipo: 'F2' }).xml.replace('<sum1:BaseImponibleOimporteNoSujeto>100.00<', `<sum1:BaseImponibleOimporteNoSujeto>${base}<`);
    expect((await enviar(regFactu([f2('L-11', '2989.00')]))).estados).not.toContain('Incorrecto');
    const acuerdo = f2('L-12', '5000.00').replace('</sum1:FechaHoraHusoGenRegistro>', '</sum1:FechaHoraHusoGenRegistro><sum1:NumRegistroAcuerdoFacturacion>ACU1</sum1:NumRegistroAcuerdoFacturacion>');
    expect((await enviar(regFactu([acuerdo]))).codigos).not.toContain('1150');
  });
});
