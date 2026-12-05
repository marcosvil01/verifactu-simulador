import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { leerCenso, type Censo } from './censo.js';
import { err } from './errores.js';
import { Informe, numerosDeSerie } from './informe.js';
import { verificarEventos } from './eventos.js';
import { validarQr, validarQrNoVerifactu } from './qr.js';
import { Reloj } from './reloj.js';
import { procesarSoap, validarRegistroNoVF } from './soap.js';
import { nuevoRequerimiento, Store } from './store.js';
import { fault } from './xml.js';

/** Misma ruta que el puerto SistemaVerifactu del WSDL oficial (SistemaFacturacion.wsdl). */
export const RUTA_SOAP = '/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP';
/** Misma ruta que el puerto sfRequerimiento del WSDL: remisión de un SIF NO VERI*FACTU bajo requerimiento. */
export const RUTA_REQUERIMIENTO = '/wlpl/TIKE-CONT/ws/SistemaFacturacion/RequerimientoSOAP';
/** Validación individual de un registro NO VERI*FACTU (doc. 0.2 §1 y opciones.js del cliente de pruebas de la AEAT). */
export const RUTA_VALIDACION_NOVF = '/wlpl/TIKE-CONT/ws/SistemaFacturacion/ValRegistroNoVF';
/** Misma ruta que el servicio de cotejo de QR de la AEAT. */
export const RUTA_QR = '/wlpl/TIKE-CONT/ValidarQR';
export const RUTA_QR_NOVF = '/wlpl/TIKE-CONT/ValidarQRNoVerifactu';
const RE_REF = /^[A-Za-z0-9]{1,18}$/;
const LIMITE_CUERPO = 8 * 1024 * 1024; // 1000 registros ocupan unos 3-4 MB
const HOSTS_LOCALES = new Set(['127.0.0.1', 'localhost', '[::1]']);

export type Fallo =
  | { type: 'error'; code: number; count: number }
  | { type: 'soap-fault'; faultstring?: string; count: number }
  | { type: 'http'; status: number; count: number }
  | { type: 'delay'; ms: number; count: number };

export interface OpcionesServidor { store?: Store; tiempoEspera?: number; censo?: Censo; reloj?: Reloj }

export interface Simulador { store: Store; fallos: Fallo[]; reloj: Reloj; informe: Informe; censo: { actual?: Censo } }

export function crearServidor(opts: OpcionesServidor = {}): Server & Simulador {
  const store = opts.store ?? new Store();
  const tiempoEspera = opts.tiempoEspera ?? 60;
  const fallos: Fallo[] = [];
  const reloj = opts.reloj ?? new Reloj();
  const informe = new Informe();
  // El censo es configuración: reset no lo borra.
  const censo: { actual?: Censo } = { actual: opts.censo };

  /** Consume el primer fallo pendiente si cumple la condición (cada uno vale para N peticiones SOAP). */
  function tomarFallo(cumple: (f: Fallo) => boolean): Fallo | undefined {
    const f = fallos[0];
    if (!f || !cumple(f)) return undefined;
    if (--f.count <= 0) fallos.shift();
    return f;
  }

  async function atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const enviar = (status: number, tipo: string, body: string) => {
      res.writeHead(status, { 'Content-Type': tipo }).end(body);
    };
    const xml = (status: number, body: string) => enviar(status, 'text/xml; charset=UTF-8', body);
    const json = (status: number, body: unknown) => enviar(status, 'application/json; charset=utf-8', JSON.stringify(body, null, 2));

    // DNS rebinding: escuchando en loopback solo se aceptan nombres locales. CSRF: Origin, si llega, debe ser el propio.
    const host = (req.headers.host ?? '').toLowerCase();
    const nombre = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
    const loopback = /^(127\.|::1$|::ffff:127\.)/.test(req.socket.localAddress ?? '');
    if (loopback && !HOSTS_LOCALES.has(nombre)) return enviar(403, 'text/plain; charset=utf-8', 'Host no permitido');
    if (req.headers.origin !== undefined && origenDe(req.headers.origin) !== host) return enviar(403, 'text/plain; charset=utf-8', 'Origin no permitido');

    const requerimiento = url.pathname === RUTA_REQUERIMIENTO;
    if (url.pathname === RUTA_SOAP || requerimiento || url.pathname === RUTA_VALIDACION_NOVF) {
      if (req.method !== 'POST') return xml(500, fault('env:Client', `Codigo[4135].${err(4135).texto}`));
      if (url.pathname === RUTA_VALIDACION_NOVF) {
        const cuerpo = await leerCuerpo(req);
        if (cuerpo === null) return demasiadoGrande(res);
        const r = await validarRegistroNoVF(cuerpo, { reloj, censo: censo.actual });
        return xml(r.status, r.body);
      }
      const cuerpo = await leerCuerpo(req);
      if (cuerpo === null) return demasiadoGrande(res);
      const f = tomarFallo((x) => x.type !== 'error'); // los 'error' solo los consume RegFactu
      if (f?.type === 'delay') await new Promise((r) => setTimeout(r, f.ms));
      if (f?.type === 'http' || f?.type === 'soap-fault') informe.falloInyectado(f.type, numerosDeSerie(cuerpo), reloj.ahora(), requerimiento);
      if (f?.type === 'http') return enviar(f.status, 'text/plain; charset=utf-8', `Error HTTP ${f.status} simulado`);
      if (f?.type === 'soap-fault') return xml(500, fault('env:Server', f.faultstring ?? 'Error técnico simulado'));
      const forzar = () => { const e = tomarFallo((x) => x.type === 'error'); return e?.type === 'error' ? e.code : undefined; };
      const r = await procesarSoap(cuerpo, store, { tiempoEspera, forzar, reloj, censo: censo.actual, informe, requerimiento });
      return xml(r.status, r.body);
    }

    if ((url.pathname === RUTA_QR || url.pathname === RUTA_QR_NOVF) && req.method === 'GET') {
      const r = url.pathname === RUTA_QR ? validarQr(url.searchParams, store) : validarQrNoVerifactu(url.searchParams);
      return enviar(r.status, r.tipo, r.body);
    }

    // --- Administración del simulador (no existe en la AEAT) ---
    // Exigir JSON (o XML) obliga al navegador a hacer preflight CORS, que este servidor nunca concede (DELETE siempre lo hace).
    const eventos = url.pathname === '/_sim/eventos/verificar';
    const tipoAdmin = eventos ? /^(application|text)\/xml\b/i : /^application\/json\b/i;
    if (url.pathname.startsWith('/_sim/') && (req.method === 'POST' || req.method === 'PUT') && !tipoAdmin.test(req.headers['content-type'] ?? '')) {
      return enviar(415, 'text/plain; charset=utf-8', `Content-Type debe ser ${eventos ? 'application/xml o text/xml' : 'application/json'}`);
    }
    if (eventos && req.method === 'POST') {
      const cuerpo = await leerCuerpo(req);
      if (cuerpo === null) return demasiadoGrande(res);
      const r = await verificarEventos(cuerpo);
      return typeof r === 'string' ? json(400, { error: r }) : json(200, r);
    }
    if (url.pathname === '/_sim/requerimientos') {
      const reqs = store.datos.requerimientos;
      if (req.method === 'GET') {
        // Lista: solo recuentos. ?ref=X: el detalle de uno, con sus registros.
        const ref = url.searchParams.get('ref');
        if (ref === null) return json(200, Object.entries(reqs).map(([r, d]) => ({ ref: r, ...d, cadenas: undefined, registros: d.registros.length + (d.noGuardados ?? 0) })));
        const d = store.requerimiento(ref);
        return d ? json(200, { ref, ...d, cadenas: undefined }) : json(404, { error: `No existe el requerimiento ${ref}` });
      }
      if (req.method === 'DELETE') {
        const ref = url.searchParams.get('ref');
        if (ref === null) store.datos.requerimientos = {};
        else if (store.requerimiento(ref)) delete reqs[ref];
        else return json(404, { error: `No existe el requerimiento ${ref}` });
        store.guardar();
        return json(200, { ok: true });
      }
      if (req.method === 'POST') {
        const cuerpo = await leerCuerpo(req);
        if (cuerpo === null) return demasiadoGrande(res);
        const ref = (leerJson(cuerpo) as { ref?: unknown } | undefined)?.ref;
        if (typeof ref !== 'string' || !RE_REF.test(ref)) return json(400, { error: 'Envía {"ref": "..."}: de 1 a 18 letras o cifras (RefRequerimiento, TextMax18Type; 4133 si no es alfanumérica)' });
        if (store.requerimiento(ref)) return json(200, { ok: true, ref });
        if (Object.keys(reqs).length >= 10000) return json(400, { error: 'Como mucho 10000 requerimientos' });
        reqs[ref] = nuevoRequerimiento(reloj.ahora().toISOString());
        store.guardar();
        return json(201, { ok: true, ref });
      }
    }
    if (url.pathname === '/_sim/records' && req.method === 'GET') return json(200, Object.values(store.datos.registros));
    if (url.pathname === '/_sim/reset' && req.method === 'POST') {
      store.reset();
      fallos.length = 0;
      informe.reset();
      return json(200, { ok: true });
    }
    if (url.pathname === '/_sim/report' && req.method === 'GET') {
      return url.searchParams.get('formato') === 'html'
        ? enviar(200, 'text/html; charset=utf-8', informe.html())
        : json(200, informe.generar());
    }
    if (url.pathname === '/_sim/clock') {
      if (req.method === 'GET') return json(200, reloj.estado());
      if (req.method === 'DELETE') { reloj.real(); return json(200, reloj.estado()); }
      if (req.method === 'POST') {
        const cuerpo = await leerCuerpo(req);
        if (cuerpo === null) return demasiadoGrande(res);
        const error = reloj.configurar(leerJson(cuerpo));
        return error ? json(400, { error }) : json(200, reloj.estado());
      }
    }
    if (url.pathname === '/_sim/censo') {
      if (req.method === 'GET') return json(200, [...(censo.actual ?? new Map()).entries()].map(([nif, nombre]) => ({ nif, nombre })));
      if (req.method === 'DELETE') { censo.actual = undefined; return json(200, { ok: true }); }
      if (req.method === 'PUT') {
        const cuerpo = await leerCuerpo(req);
        if (cuerpo === null) return demasiadoGrande(res);
        const leido = leerCenso(leerJson(cuerpo));
        if (typeof leido === 'string') return json(400, { error: leido });
        censo.actual = leido;
        return json(200, { ok: true, entradas: leido.size });
      }
    }
    if (url.pathname === '/_sim/faults') {
      if (req.method === 'GET') return json(200, fallos);
      if (req.method === 'DELETE') { fallos.length = 0; return json(200, { ok: true }); }
      if (req.method === 'POST') {
        const cuerpo = await leerCuerpo(req);
        if (cuerpo === null) return demasiadoGrande(res);
        const f = validarFallo(cuerpo);
        if (typeof f === 'string') return json(400, { error: f });
        fallos.push(f);
        return json(201, fallos);
      }
    }
    return enviar(404, 'text/plain; charset=utf-8', 'No encontrado');
  }

  const servidor = createServer((req, res) => {
    atender(req, res).catch((e: unknown) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/xml; charset=UTF-8' })
          .end(fault('env:Server', `Error interno del simulador: ${e instanceof Error ? e.message : String(e)}`));
      }
    });
  });
  return Object.assign(servidor, { store, fallos, reloj, informe, censo });
}

function leerJson(cuerpo: string): unknown {
  try { return JSON.parse(cuerpo); } catch { return undefined; }
}

function origenDe(origin: string): string {
  try { return new URL(origin).host; } catch { return ''; }
}

/** 413 con cierre de conexión. El cuerpo ya se ha leído (y descartado) para que el cliente reciba el 413 y no un reset. */
function demasiadoGrande(res: ServerResponse): void {
  res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' }).end('Petición demasiado grande');
}

function leerCuerpo(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const trozos: Buffer[] = [];
    let total = 0;
    req.on('data', (c: Buffer) => {
      total += c.length;
      if (total <= LIMITE_CUERPO) trozos.push(c);
      else trozos.length = 0;
      if (total > 4 * LIMITE_CUERPO) { req.destroy(); resolve(null); } // no drenar sin fin
    });
    req.on('end', () => resolve(total > LIMITE_CUERPO ? null : Buffer.concat(trozos).toString('utf8')));
    req.on('error', reject);
  });
}

const entero = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

function validarFallo(cuerpo: string | null): Fallo | string {
  let f: Record<string, unknown>;
  try { f = JSON.parse(cuerpo ?? '') as Record<string, unknown>; } catch { return 'JSON no válido'; }
  const count = f.count ?? 1;
  if (!entero(count, 1, 100000)) return 'count debe ser un entero entre 1 y 100000';
  switch (f.type) {
    case 'error': return entero(f.code, 1, 99999) ? { type: 'error', code: f.code as number, count: count as number } : 'code debe ser un código de error numérico';
    case 'http': return entero(f.status, 400, 599) ? { type: 'http', status: f.status as number, count: count as number } : 'status debe estar entre 400 y 599';
    case 'delay': return entero(f.ms, 0, 600000) ? { type: 'delay', ms: f.ms as number, count: count as number } : 'ms debe estar entre 0 y 600000';
    case 'soap-fault':
      if (f.faultstring !== undefined && typeof f.faultstring !== 'string') return 'faultstring debe ser texto';
      return { type: 'soap-fault', faultstring: f.faultstring as string | undefined, count: count as number };
    default: return 'type debe ser error, soap-fault, http o delay';
  }
}
