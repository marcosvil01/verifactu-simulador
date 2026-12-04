import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Nodo } from './xml.js';

export type EstadoGuardado = 'Correcto' | 'AceptadoConErrores' | 'Anulado';

export interface Registro {
  IDEmisorFactura: string;
  NumSerieFactura: string;
  FechaExpedicionFactura: string;
  estado: EstadoGuardado;
  codigoError?: number;
  descripcionError?: string;
  /** Datos del último RegistroAlta aceptado (tal como llegaron); no hay si solo existe una anulación. */
  alta?: Nodo;
  importeTotal?: string;
  csv: string;
  idPeticion: string;
  nifPresentador: string;
  timestamp: string;
}

/** Último registro recibido de una cadena (NIF obligado + sistema informático + instalación). */
export interface Eslabon { IDEmisorFactura: string; NumSerieFactura: string; FechaExpedicionFactura: string; Huella: string }

/**
 * ultimo = último registro nuevo recibido; huellas = todas las recibidas (para reconocer reenvíos);
 * aceptados = ya hay algún registro aceptado (la AEAT no guarda los rechazados), para el aviso 2007.
 */
export interface Cadena { ultimo: Eslabon; huellas: string[]; aceptados?: boolean }

export interface Datos {
  registros: Record<string, Registro>;
  cadenas: Record<string, Cadena>;
  secuencia: number;
}

const esObjeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function cargar(fichero: string): Datos {
  let d: unknown;
  try { d = JSON.parse(readFileSync(fichero, 'utf8')); } catch (e) { d = e; }
  const valido = esObjeto(d) && esObjeto(d.registros) && esObjeto(d.cadenas) && Number.isInteger(d.secuencia)
    && Object.values(d.registros).every((r) => esObjeto(r) && typeof r.NumSerieFactura === 'string' && typeof r.estado === 'string')
    && Object.values(d.cadenas).every((c) => esObjeto(c) && esObjeto(c.ultimo) && Array.isArray(c.huellas));
  if (!valido) throw new Error(`El fichero de datos ${fichero} no es un estado válido del simulador (¿truncado o de otro programa?). Bórralo o usa otro --data.`);
  return d as Datos;
}

export const claveFactura = (nif: string, num: string, fecha: string) => `${nif}|${num}|${fecha}`;

export class Store {
  datos: Datos = { registros: {}, cadenas: {}, secuencia: 0 };

  constructor(private readonly fichero?: string) {
    if (fichero && existsSync(fichero)) this.datos = cargar(fichero);
  }

  /** Escritura atómica: un corte a mitad no deja el fichero truncado. */
  guardar(): void {
    if (!this.fichero) return;
    writeFileSync(`${this.fichero}.tmp`, JSON.stringify(this.datos, null, 2));
    renameSync(`${this.fichero}.tmp`, this.fichero);
  }

  reset(): void {
    this.datos = { registros: {}, cadenas: {}, secuencia: 0 };
    this.guardar();
  }

  siguiente(): number { return ++this.datos.secuencia; }
}
