// Sustituto de node:fs en el probador del navegador. Los XSD y errores.properties van dentro del paquete
// (virtual:archivos, ver scripts/build-probador.mjs). No hay disco: el estado vive en memoria.
import archivos from 'virtual:archivos';

const nombre = (f: string | URL) => String(f).split('/').pop() ?? '';

export function readFileSync(f: string | URL): string {
  const texto = archivos[nombre(f)];
  if (texto === undefined) throw new Error(`${nombre(f)} no está en el probador`);
  return texto;
}

export const existsSync = () => false;

export function writeFileSync(): never {
  throw new Error('El probador no guarda en disco');
}

export const renameSync = writeFileSync;
