// Comprobador local de un lote exportado de registros de evento (POST /_sim/eventos/verificar). Simulado: no existe en la
// AEAT, que nunca recibe eventos (solo se conservan y exportan: Orden HAC/1177/2024, anexo apdo. 5; RD 1007/2023, art. 8.3).
import { verificarFirma } from './firma.js';
import { camposEvento, cadenaHuella, huella } from './hash.js';
import { bienFormado, elementosAutonomos, nodo, parsear, txt, validar } from './xml.js';

export interface Problema { evento?: number; tipo: 'xsd' | 'huella' | 'cadena' | 'firma' | 'resumen'; detalle: string }
export interface ResultadoEventos {
  simulado: true;
  resultado: 'correcto' | 'con problemas';
  eventos: number;
  firmas: { validas: number; noValidas: number; ausentes: number };
  problemas: Problema[];
  avisos: Problema[];
  nota: string;
}

const RE_EVENTO = /<(?:[\w.-]+:)?RegistroEvento\b[\s\S]*?<\/(?:[\w.-]+:)?RegistroEvento\s*>/g;
const MAX_EVENTOS = 10000;
const SEIS_HORAS = 6 * 3600 * 1000;
const NOTA = '[simulador] La AEAT no recibe eventos: esta comprobación es propia del simulador. Huella: especificación de huella v0.1.2 §3.c '
  + '(la AEAT no publica ningún ejemplo de huella de evento). Firma: diagnóstico sin cadena de confianza. Resumen cada 6 h: Orden art. 9.2, '
  + 'con el tiempo de funcionamiento deducido de las fechas de los eventos.';

/**
 * Lote: un RegistroEvento suelto o cualquier elemento raíz que los contenga (simulado: la AEAT no define un formato de exportación).
 * Devuelve el resultado, o un texto de error si el cuerpo no se puede leer.
 */
export async function verificarEventos(xml: string): Promise<ResultadoEventos | string> {
  if (!xml.trim()) return 'Cuerpo vacío: envía un RegistroEvento o un lote de ellos.';
  if (/<!DOCTYPE/i.test(xml)) return 'No se admite DOCTYPE.';
  const wf = bienFormado(xml);
  if (wf !== true) return `XML mal formado: ${wf}`;
  const bloques = [...xml.matchAll(RE_EVENTO)];
  if (!bloques.length) return 'No hay ningún RegistroEvento.';
  if (bloques.length > MAX_EVENTOS) return `Como mucho ${MAX_EVENTOS} eventos por lote.`;
  const docs = elementosAutonomos(xml, bloques.map((b): [number, number] => [b.index, b.index + b[0].length]));

  const problemas: Problema[] = [], avisos: Problema[] = [];
  const firmas = { validas: 0, noValidas: 0, ausentes: 0 };
  const xsd = await validar(docs.map((contents, i) => ({ fileName: `e${i}.xml`, contents })), 'evento');
  for (const e of xsd.errors.slice(0, 100)) {
    const i = /^e(\d+)\.xml$/.exec(e.loc?.fileName ?? '');
    problemas.push({ evento: i ? Number(i[1]) : undefined, tipo: 'xsd', detalle: e.message.trim().slice(0, 300) });
  }

  // Cadena por obligado y SIF (Orden art. 2.b y 9.3): último evento visto de cada una.
  const cadenas = new Map<string, { tipo: string; fecha: string; huella: string; t: number }>();
  const porCadena = new Map<string, Array<{ i: number; tipo: string; t: number }>>();
  docs.forEach((doc, i) => {
    const ev = nodo(parsear(doc), 'RegistroEvento/Evento') ?? {};
    const si = nodo(ev, 'SistemaInformatico');
    const fecha = txt(ev, 'FechaHoraHusoGenEvento')?.trim() ?? '', tipo = txt(ev, 'TipoEvento')?.trim() ?? '';
    const declarada = txt(ev, 'HuellaEvento')?.trim() ?? '';
    const campos = camposEvento({
      NIFProductor: txt(si, 'NIF'), IDProductor: txt(si, 'IDOtro/ID'), IdSistemaInformatico: txt(si, 'IdSistemaInformatico') ?? '',
      Version: txt(si, 'Version') ?? '', NumeroInstalacion: txt(si, 'NumeroInstalacion') ?? '', NIFObligado: txt(ev, 'ObligadoEmision/NIF') ?? '',
      TipoEvento: tipo, HuellaEventoAnterior: txt(ev, 'Encadenamiento/EventoAnterior/HuellaEvento'), FechaHoraHusoGenEvento: fecha,
    });
    if (huella(campos) !== declarada) {
      problemas.push({ evento: i, tipo: 'huella', detalle: `HuellaEvento ${declarada || '(vacía)'}; la esperada es ${huella(campos)} para la cadena: ${cadenaHuella(campos)}` });
    }

    const clave = [txt(ev, 'ObligadoEmision/NIF'), txt(si, 'NIF') ?? txt(si, 'IDOtro/ID'), txt(si, 'IdSistemaInformatico'), txt(si, 'NumeroInstalacion')].join('|');
    const previo = cadenas.get(clave), t = Date.parse(fecha);
    const ant = nodo(ev, 'Encadenamiento/EventoAnterior');
    if (previo && txt(ev, 'Encadenamiento/PrimerEvento') === 'S') problemas.push({ evento: i, tipo: 'cadena', detalle: 'PrimerEvento=S, pero ya hay eventos anteriores de este SIF y obligado en el lote.' });
    if (previo && ant && (txt(ant, 'TipoEvento')?.trim() !== previo.tipo || txt(ant, 'FechaHoraHusoGenEvento')?.trim() !== previo.fecha || txt(ant, 'HuellaEvento')?.trim() !== previo.huella)) {
      problemas.push({ evento: i, tipo: 'cadena', detalle: `EventoAnterior no es el evento anterior del lote: TipoEvento=${previo.tipo}, FechaHoraHusoGenEvento=${previo.fecha}, HuellaEvento=${previo.huella}` });
    }
    if (previo && t < previo.t) problemas.push({ evento: i, tipo: 'cadena', detalle: `FechaHoraHusoGenEvento ${fecha} es anterior a la del evento anterior (${previo.fecha}).` });
    cadenas.set(clave, { tipo, fecha, huella: declarada, t });
    if (!Number.isNaN(t)) porCadena.set(clave, [...(porCadena.get(clave) ?? []), { i, tipo, t }]);

    const f = verificarFirma(doc, { nifs: [txt(ev, 'ObligadoEmision/NIF') ?? ''], fecha });
    if (f.estado === 'valida') firmas.validas++; else if (f.estado === 'ausente') firmas.ausentes++; else firmas.noValidas++;
    for (const p of f.problemas) problemas.push({ evento: i, tipo: 'firma', detalle: p });
    for (const a of f.avisos) avisos.push({ evento: i, tipo: 'firma', detalle: a });
  });

  // Resumen (tipo 10) cada 6 h de funcionamiento y antes de cerrar (Orden art. 9.2). Simulado: se da por funcionando sin
  // parar entre eventos seguidos; tras un resumen el sistema pudo apagarse, así que el tramo siguiente empieza en el próximo evento.
  for (const lista of porCadena.values()) {
    lista.sort((a, b) => a.t - b.t);
    let inicio: number | undefined, avisado = false;
    for (const e of lista) {
      if (inicio === undefined) { inicio = e.t; avisado = false; }
      if (e.t - inicio > SEIS_HORAS && !avisado) {
        problemas.push({ evento: e.i, tipo: 'resumen', detalle: `Más de 6 h de funcionamiento sin registro resumen de eventos (tipo 10) desde ${new Date(inicio).toISOString()}.` });
        avisado = true;
      }
      if (e.tipo === '10') inicio = undefined;
    }
    const ultimo = lista[lista.length - 1];
    if (ultimo && ultimo.tipo !== '10') {
      avisos.push({ evento: ultimo.i, tipo: 'resumen', detalle: 'El lote no termina con un registro resumen (tipo 10): hay que generarlo antes de cerrar o apagar el sistema.' });
    }
  }
  problemas.sort((a, b) => (a.evento ?? -1) - (b.evento ?? -1));
  return { simulado: true, resultado: problemas.length ? 'con problemas' : 'correcto', eventos: docs.length, firmas, problemas, avisos, nota: NOTA };
}
