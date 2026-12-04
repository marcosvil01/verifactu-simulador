import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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

/** ultimo = último registro nuevo recibido; huellas = todas las recibidas (para reconocer reenvíos). */
export interface Cadena { ultimo: Eslabon; huellas: string[] }

export interface Datos {
  registros: Record<string, Registro>;
  cadenas: Record<string, Cadena>;
  secuencia: number;
}

export const claveFactura = (nif: string, num: string, fecha: string) => `${nif}|${num}|${fecha}`;

export class Store {
  datos: Datos = { registros: {}, cadenas: {}, secuencia: 0 };

  constructor(private readonly fichero?: string) {
    if (fichero && existsSync(fichero)) this.datos = JSON.parse(readFileSync(fichero, 'utf8')) as Datos;
  }

  guardar(): void {
    if (this.fichero) writeFileSync(this.fichero, JSON.stringify(this.datos, null, 2));
  }

  reset(): void {
    this.datos = { registros: {}, cadenas: {}, secuencia: 0 };
    this.guardar();
  }

  siguiente(): number { return ++this.datos.secuencia; }
}
