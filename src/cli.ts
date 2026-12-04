#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { crearServidor, RUTA_QR, RUTA_SOAP } from './server.js';
import { Store } from './store.js';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '8080' },
    host: { type: 'string', default: '127.0.0.1' },
    data: { type: 'string' },
    wait: { type: 'string', default: '60' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(`Uso: verifactu-simulador [--port 8080] [--host 127.0.0.1] [--data fichero.json] [--wait 60]

  --port   Puerto HTTP (por defecto 8080)
  --host   Interfaz en la que escuchar (por defecto 127.0.0.1)
  --data   Guarda y recupera el estado en este fichero JSON (por defecto, solo en memoria)
  --wait   Valor de TiempoEsperaEnvio en las respuestas, en segundos (por defecto 60)`);
  process.exit(0);
}

const port = Number(values.port), wait = Number(values.wait);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port no válido: ${values.port}`);
if (!Number.isInteger(wait) || wait < 0 || wait > 9999) throw new Error(`--wait no válido: ${values.wait}`);

const servidor = crearServidor({ store: new Store(values.data), tiempoEspera: wait });
servidor.listen(port, values.host, () => {
  const base = `http://${values.host}:${port}`;
  console.log(`Simulador VERI*FACTU escuchando en ${base}`);
  console.log(`  SOAP:  ${base}${RUTA_SOAP}`);
  console.log(`  QR:    ${base}${RUTA_QR}?nif=...&numserie=...&fecha=DD-MM-AAAA&importe=...`);
  console.log(`  Admin: ${base}/_sim/records | /_sim/faults | /_sim/reset`);
  if (values.data) console.log(`  Datos: ${values.data}`);
});
