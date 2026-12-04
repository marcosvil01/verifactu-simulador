// Códigos y textos oficiales: errores.properties publicado por la AEAT (Portal de Desarrolladores).
import { readFileSync } from 'node:fs';

export const SCHEMAS_DIR = new URL('../schemas/', import.meta.url);

/** envio = rechaza el envío completo (SOAP Fault); rechazo = registro Incorrecto; aviso = AceptadoConErrores. */
export type Categoria = 'envio' | 'rechazo' | 'aviso';
export interface ErrorAeat { codigo: number; texto: string; categoria: Categoria }

function cargar(): Map<number, ErrorAeat> {
  const mapa = new Map<number, ErrorAeat>();
  const texto = readFileSync(new URL('errores.properties', SCHEMAS_DIR), 'latin1');
  let categoria: Categoria = 'envio';
  for (const linea of texto.split(/\r?\n/)) {
    if (linea.startsWith('*')) {
      if (linea.includes('rechazo de la factura')) categoria = 'rechazo';
      else if (linea.includes('aceptación del registro')) categoria = 'aviso';
      continue;
    }
    const m = /^\s*(\d+)\s*=\s*(.*?)\s*$/.exec(linea);
    if (m) mapa.set(Number(m[1]), { codigo: Number(m[1]), texto: m[2], categoria });
  }
  return mapa;
}

export const ERRORES = cargar();

export function err(codigo: number): ErrorAeat {
  return ERRORES.get(codigo) ?? { codigo, texto: `Error ${codigo} (código no publicado por la AEAT)`, categoria: 'rechazo' };
}
