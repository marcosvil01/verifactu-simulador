#!/usr/bin/env node
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { crearServidor, RUTA_QR, RUTA_SOAP } from './server.js';
import { Store } from './store.js';

const USO = `Uso: verifactu-simulador [--port 8080] [--host 127.0.0.1] [--data fichero.json] [--wait 60]

  --port   Puerto HTTP (por defecto 8080; 0 = uno libre)
  --host   Interfaz en la que escuchar (por defecto 127.0.0.1)
  --data   Guarda y recupera el estado en este fichero JSON (por defecto, solo en memoria)
  --wait   Valor de TiempoEsperaEnvio en las respuestas, en segundos (por defecto 60)`;

function salir(mensaje: string, codigo: number): never {
  console.error(mensaje);
  process.exit(codigo);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      port: { type: 'string', default: '8080' },
      host: { type: 'string', default: '127.0.0.1' },
      data: { type: 'string' },
      wait: { type: 'string', default: '60' },
      help: { type: 'boolean', short: 'h' },
    },
  }));
} catch (e) {
  salir(`${e instanceof Error ? e.message : String(e)}\n\n${USO}`, 2);
}

if (values.help) {
  console.log(USO);
  process.exit(0);
}

const port = Number(values.port), wait = Number(values.wait);
if (!Number.isInteger(port) || port < 0 || port > 65535) salir(`--port no válido: ${values.port}\n\n${USO}`, 2);
if (!Number.isInteger(wait) || wait < 0 || wait > 9999) salir(`--wait no válido: ${values.wait}\n\n${USO}`, 2);

let store: Store;
try {
  store = new Store(values.data);
} catch (e) {
  salir(e instanceof Error ? e.message : String(e), 1);
}

const servidor = crearServidor({ store, tiempoEspera: wait });
servidor.on('error', (e: NodeJS.ErrnoException) => {
  salir(e.code === 'EADDRINUSE' ? `El puerto ${port} ya está en uso en ${values.host}. Usa otro con --port.` : `No se pudo arrancar el servidor: ${e.message}`, 1);
});
servidor.listen(port, values.host, () => {
  const host = values.host.includes(':') ? `[${values.host}]` : values.host;
  const base = `http://${host}:${(servidor.address() as AddressInfo).port}`;
  console.log(`Simulador VERI*FACTU escuchando en ${base}`);
  console.log(`  SOAP:  ${base}${RUTA_SOAP}`);
  console.log(`  QR:    ${base}${RUTA_QR}?nif=...&numserie=...&fecha=DD-MM-AAAA&importe=...`);
  console.log(`  Admin: ${base}/_sim/records | /_sim/faults | /_sim/reset`);
  if (values.data) console.log(`  Datos: ${values.data}`);
});
