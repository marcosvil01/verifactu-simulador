// Censo simulado: lista NIF + nombre que sustituye al censo real de la AEAT, que el simulador no tiene.

const LETRAS_DNI = 'TRWAGMYFPDXBNJZSQVHLCKE';

/** Letra o dígito de control de un NIF español: DNI, NIE (X/Y/Z), K/L/M y personas jurídicas. */
export function nifValido(nif: string): boolean {
  const n = nif.toUpperCase();
  const fisica = /^(\d{8}|[XYZ]\d{7}|[KLM]\d{7})([A-Z])$/.exec(n);
  if (fisica) {
    const numero = Number(fisica[1].replace(/^[KLM]/, '').replace(/^X/, '0').replace(/^Y/, '1').replace(/^Z/, '2'));
    return LETRAS_DNI[numero % 23] === fisica[2];
  }
  const juridica = /^([ABCDEFGHJNPQRSUVW])(\d{7})([0-9A-J])$/.exec(n);
  if (!juridica) return false;
  let suma = 0;
  [...juridica[2]].forEach((c, i) => {
    const d = Number(c);
    suma += i % 2 === 0 ? Math.floor((d * 2) / 10) + ((d * 2) % 10) : d;
  });
  const control = (10 - (suma % 10)) % 10;
  const letra = 'JABCDEFGHI'[control], digito = String(control), tipo = juridica[1];
  // N, P, Q, R, S, W llevan letra de control; A, B, E, H, dígito; el resto, cualquiera de los dos.
  if ('NPQRSW'.includes(tipo)) return juridica[3] === letra;
  if ('ABEH'.includes(tipo)) return juridica[3] === digito;
  return juridica[3] === letra || juridica[3] === digito;
}

/** Comparación de nombres sin mayúsculas, tildes ni espacios repetidos. */
export const normalizarNombre = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

export type Censo = Map<string, string>;

/** JSON [{ "nif", "nombre" }] -> censo, o un mensaje de error. */
export function leerCenso(v: unknown): Censo | string {
  if (!Array.isArray(v)) return 'El censo debe ser una lista [{"nif": "...", "nombre": "..."}]';
  if (v.length > 10000) return 'El censo admite como mucho 10000 entradas';
  const censo: Censo = new Map();
  for (const [i, e] of v.entries()) {
    const o = (typeof e === 'object' && e !== null ? e : {}) as Record<string, unknown>;
    if (typeof o.nif !== 'string' || typeof o.nombre !== 'string' || !o.nombre.trim() || o.nombre.length > 120) {
      return `Entrada ${i}: hacen falta "nif" y "nombre" (texto, nombre de 1 a 120 caracteres)`;
    }
    if (!nifValido(o.nif)) return `Entrada ${i}: el NIF ${o.nif} no es válido (letra o dígito de control)`;
    censo.set(o.nif.toUpperCase(), o.nombre);
  }
  return censo;
}

export const enCenso = (censo: Censo, nif: string | undefined) => nif !== undefined && censo.has(nif.toUpperCase());

/** true si el nombre coincide con el del censo para ese NIF. */
export const nombreCoincide = (censo: Censo, nif: string, nombre: string | undefined) =>
  nombre !== undefined && normalizarNombre(censo.get(nif.toUpperCase()) ?? '') === normalizarNombre(nombre);
