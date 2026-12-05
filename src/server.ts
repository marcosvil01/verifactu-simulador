import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { crearSimulador, type OpcionesServidor, type Simulador } from './simulador.js';
import { fault } from './xml.js';

export { RUTA_QR, RUTA_QR_NOVF, RUTA_REQUERIMIENTO, RUTA_SOAP, RUTA_VALIDACION_NOVF } from './simulador.js';
export type { Fallo, OpcionesServidor, Peticion, Respuesta, Simulador } from './simulador.js';

const LIMITE_CUERPO = 8 * 1024 * 1024; // 1000 registros ocupan unos 3-4 MB
const HOSTS_LOCALES = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function crearServidor(opts: OpcionesServidor = {}): Server & Simulador {
  const sim = crearSimulador(opts);

  async function atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const enviar = (status: number, tipo: string, body: string) => {
      res.writeHead(status, { 'Content-Type': tipo }).end(body);
    };

    // DNS rebinding: escuchando en loopback solo se aceptan nombres locales. CSRF: Origin, si llega, debe ser el propio.
    const host = (req.headers.host ?? '').toLowerCase();
    const nombre = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
    const loopback = /^(127\.|::1$|::ffff:127\.)/.test(req.socket.localAddress ?? '');
    if (loopback && !HOSTS_LOCALES.has(nombre)) return enviar(403, 'text/plain; charset=utf-8', 'Host no permitido');
    if (req.headers.origin !== undefined && origenDe(req.headers.origin) !== host) return enviar(403, 'text/plain; charset=utf-8', 'Origin no permitido');

    const cuerpo = await leerCuerpo(req);
    if (cuerpo === null) return demasiadoGrande(res);
    const r = await sim.atender({ method: req.method ?? 'GET', url: req.url ?? '/', contentType: req.headers['content-type'], body: cuerpo });
    enviar(r.status, r.tipo, r.body);
  }

  const servidor = createServer((req, res) => {
    atender(req, res).catch((e: unknown) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/xml; charset=UTF-8' })
          .end(fault('env:Server', `Error interno del simulador: ${e instanceof Error ? e.message : String(e)}`));
      }
    });
  });
  return Object.assign(servidor, sim);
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

