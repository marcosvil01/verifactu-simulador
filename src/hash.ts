// Huella VERI*FACTU según «Detalle de las especificaciones técnicas para generación de la
// huella o hash de los registros de facturación», AEAT v0.1.2 (27/08/2024).
import { createHash } from 'node:crypto';

export type Campos = ReadonlyArray<readonly [string, string | undefined]>;

/** nombre1=valor1&nombre2=valor2... con valores recortados; campo ausente => "nombre=". */
export function cadenaHuella(campos: Campos): string {
  return campos.map(([k, v]) => `${k}=${(v ?? '').trim()}`).join('&');
}

/** SHA-256 de la cadena en UTF-8, hexadecimal en mayúsculas (64 caracteres). */
export function huella(campos: Campos): string {
  return createHash('sha256').update(cadenaHuella(campos), 'utf8').digest('hex').toUpperCase();
}

export interface DatosAlta {
  IDEmisorFactura: string; NumSerieFactura: string; FechaExpedicionFactura: string;
  TipoFactura: string; CuotaTotal: string; ImporteTotal: string;
  HuellaAnterior?: string; FechaHoraHusoGenRegistro: string;
}
export interface DatosAnulacion {
  IDEmisorFacturaAnulada: string; NumSerieFacturaAnulada: string; FechaExpedicionFacturaAnulada: string;
  HuellaAnterior?: string; FechaHoraHusoGenRegistro: string;
}

export function camposAlta(d: DatosAlta, cuota = d.CuotaTotal, importe = d.ImporteTotal): Campos {
  return [
    ['IDEmisorFactura', d.IDEmisorFactura], ['NumSerieFactura', d.NumSerieFactura],
    ['FechaExpedicionFactura', d.FechaExpedicionFactura], ['TipoFactura', d.TipoFactura],
    ['CuotaTotal', cuota], ['ImporteTotal', importe], ['Huella', d.HuellaAnterior],
    ['FechaHoraHusoGenRegistro', d.FechaHoraHusoGenRegistro],
  ];
}

export function camposAnulacion(d: DatosAnulacion): Campos {
  return [
    ['IDEmisorFacturaAnulada', d.IDEmisorFacturaAnulada], ['NumSerieFacturaAnulada', d.NumSerieFacturaAnulada],
    ['FechaExpedicionFacturaAnulada', d.FechaExpedicionFacturaAnulada], ['Huella', d.HuellaAnterior],
    ['FechaHoraHusoGenRegistro', d.FechaHoraHusoGenRegistro],
  ];
}

export interface DatosEvento {
  NIFProductor?: string; IDProductor?: string; IdSistemaInformatico: string; Version: string; NumeroInstalacion: string;
  NIFObligado: string; TipoEvento: string; HuellaEventoAnterior?: string; FechaHoraHusoGenEvento: string;
}

/** Spec §3.c: la clave NIF sale dos veces (productor del SIF y obligado). */
export function camposEvento(d: DatosEvento): Campos {
  return [
    ['NIF', d.NIFProductor], ['ID', d.IDProductor], ['IdSistemaInformatico', d.IdSistemaInformatico], ['Version', d.Version],
    ['NumeroInstalacion', d.NumeroInstalacion], ['NIF', d.NIFObligado], ['TipoEvento', d.TipoEvento],
    ['HuellaEvento', d.HuellaEventoAnterior], ['FechaHoraHusoGenEvento', d.FechaHoraHusoGenEvento],
  ];
}

/** "123.1" y "123.10" son igual de válidos para la huella (spec §3): todas las grafías equivalentes. */
export function variantesImporte(raw: string): string[] {
  const v = raw.trim();
  const m = /^([+-]?\d+)(?:\.(\d{0,2}))?$/.exec(v);
  if (!m) return [v];
  const ent = m[1], dec = (m[2] ?? '').replace(/0+$/, '');
  return [...new Set([v, dec ? `${ent}.${dec}` : ent, `${ent}.${dec.padEnd(1, '0')}`, `${ent}.${dec.padEnd(2, '0')}`])];
}

/** ¿La huella declarada coincide con alguna grafía admitida de los importes? */
export function huellaAltaValida(d: DatosAlta, declarada: string): boolean {
  for (const c of variantesImporte(d.CuotaTotal))
    for (const i of variantesImporte(d.ImporteTotal))
      if (huella(camposAlta(d, c, i)) === declarada.trim()) return true;
  return false;
}
