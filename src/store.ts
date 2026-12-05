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
 * ultimo = último registro nuevo recibido; huellas = las últimas MAX_HUELLAS_CADENA recibidas (para reconocer reenvíos);
 * aceptados = ya hay algún registro aceptado (la AEAT no guarda los rechazados), para el aviso 2007.
 */
/** Tope de huellas por cadena: sin él crecían sin límite (y con --data el JSON entero se reescribe en cada envío). */
export const MAX_HUELLAS_CADENA = 10000;

export interface Cadena { ultimo: Eslabon; huellas: string[]; aceptados?: boolean }

/** Registro recibido por RequerimientoSOAP: cada uno se da de alta como nuevo (SWeb §10), sin tocar los de VERI*FACTU. */
export interface RegistroRequerimiento {
  IDEmisorFactura: string; NumSerieFactura: string; FechaExpedicionFactura: string; TipoOperacion: 'Alta' | 'Anulacion';
  estado: 'Correcto' | 'AceptadoConErrores' | 'Incorrecto'; codigoError?: number; firma: 'valida' | 'no valida' | 'ausente'; timestamp: string;
}

/** Requerimiento de la AEAT dado de alta en /_sim/requerimientos (simulado) y lo recibido para él. */
export interface Requerimiento {
  creado: string;
  /** Momento del envío con FinRequerimiento=S. */
  cerrado?: string;
  envios: number;
  enviosTrasCierre: number;
  registros: RegistroRequerimiento[];
  /** Registros recibidos que no se guardan en registros por pasar de MAX_REGISTROS_REQUERIMIENTO. */
  noGuardados?: number;
  /** Cadenas de los registros de este requerimiento: separadas de las de VERI*FACTU (SWeb §6.6). */
  cadenas: Record<string, Cadena>;
}

export interface Datos {
  registros: Record<string, Registro>;
  cadenas: Record<string, Cadena>;
  secuencia: number;
  /** RefRequerimiento -> requerimiento. Sistemas de gestión distintos en la AEAT: nada se comparte con registros/cadenas. */
  requerimientos: Record<string, Requerimiento>;
}

const esObjeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function cargar(fichero: string): Datos {
  let d: unknown;
  try { d = JSON.parse(readFileSync(fichero, 'utf8')); } catch (e) { d = e; }
  const valido = esObjeto(d) && esObjeto(d.registros) && esObjeto(d.cadenas) && Number.isInteger(d.secuencia)
    && Object.values(d.registros).every((r) => esObjeto(r) && typeof r.NumSerieFactura === 'string' && typeof r.estado === 'string')
    && Object.values(d.cadenas).every((c) => esObjeto(c) && esObjeto(c.ultimo) && Array.isArray(c.huellas))
    // Ficheros de versiones anteriores no tienen requerimientos.
    && (d.requerimientos === undefined || (esObjeto(d.requerimientos)
      && Object.values(d.requerimientos).every((r) => esObjeto(r) && Array.isArray(r.registros) && esObjeto(r.cadenas))));
  if (!valido) throw new Error(`El fichero de datos ${fichero} no es un estado válido del simulador (¿truncado o de otro programa?). Bórralo o usa otro --data.`);
  const datos = d as unknown as Datos;
  return { ...datos, requerimientos: datos.requerimientos ?? {} };
}

/** Tope de registros guardados por requerimiento: con --data el JSON entero se reescribe en cada envío. */
export const MAX_REGISTROS_REQUERIMIENTO = 10000;

/** Guarda los registros de un envío hasta el tope; del resto solo cuenta cuántos son. */
export function anotarRegistros(req: Requerimiento, nuevos: RegistroRequerimiento[], max = MAX_REGISTROS_REQUERIMIENTO): void {
  const caben = Math.max(0, max - req.registros.length);
  req.registros.push(...nuevos.slice(0, caben));
  if (nuevos.length > caben) req.noGuardados = (req.noGuardados ?? 0) + nuevos.length - caben;
}

export const nuevoRequerimiento = (creado: string): Requerimiento => ({ creado, envios: 0, enviosTrasCierre: 0, registros: [], cadenas: {} });

export const claveFactura = (nif: string, num: string, fecha: string) => `${nif}|${num}|${fecha}`;

export class Store {
  datos: Datos = { registros: {}, cadenas: {}, secuencia: 0, requerimientos: {} };

  constructor(private readonly fichero?: string) {
    if (fichero && existsSync(fichero)) this.datos = cargar(fichero);
  }

  /** Requerimiento dado de alta con esa referencia (sin heredar de Object.prototype: «constructor» es alfanumérica). */
  requerimiento(ref: string): Requerimiento | undefined {
    return Object.hasOwn(this.datos.requerimientos, ref) ? this.datos.requerimientos[ref] : undefined;
  }

  /** Escritura atómica: un corte a mitad no deja el fichero truncado. */
  guardar(): void {
    if (!this.fichero) return;
    writeFileSync(`${this.fichero}.tmp`, JSON.stringify(this.datos, null, 2));
    renameSync(`${this.fichero}.tmp`, this.fichero);
  }

  /** Las referencias de requerimiento son configuración (como el censo): se conservan, vacías. */
  reset(): void {
    const requerimientos = Object.fromEntries(Object.entries(this.datos.requerimientos).map(([ref, r]) => [ref, nuevoRequerimiento(r.creado)]));
    this.datos = { registros: {}, cadenas: {}, secuencia: 0, requerimientos };
    this.guardar();
  }

  siguiente(): number { return ++this.datos.secuencia; }
}
