// Cotejo de QR según «Detalle de las especificaciones técnicas del código QR de la factura», AEAT v0.5.0 (10/12/2025).
import { claveFactura, type Store } from './store.js';
import { esc } from './xml.js';

const ERRORES_QR: Record<string, string> = {
  1001: 'No se ha remitido el parámetro: nif (El parámetro "nif" es el número de identificación fiscal (NIF) del obligado a expedir la factura)',
  1002: 'No se ha remitido el parámetro: numserie (El parámetro "numserie" es el número de serie y número de factura que identifica a la factura emitida)',
  1003: 'No se ha remitido el parámetro: fecha (El parámetro "fecha" es la fecha de expedición de la factura)',
  1004: 'No se ha remitido el parámetro: importe (El parámetro "importe" es el importe total de la factura)',
  2001: 'El NIF tiene un formato erróneo o no es válido',
  2002: 'El número de serie excede el número máximo de caracteres',
  2003: 'El número de serie contiene caracteres no permitidos',
  2004: 'La fecha de expedición tiene formato inválido y debe tener el formato DD-MM-AAAA',
  2005: 'El importe tiene un formato incorrecto',
  2006: 'El importe excede el número máximo de caracteres',
};

export function validarQr(params: URLSearchParams, store: Store): { status: number; tipo: string; body: string } {
  const nif = params.get('nif'), numserie = params.get('numserie'), fecha = params.get('fecha'), importe = params.get('importe');
  const codigos: string[] = [];
  if (!nif) codigos.push('1001');
  if (!numserie) codigos.push('1002');
  if (!fecha) codigos.push('1003');
  if (!importe) codigos.push('1004');
  if (nif && !/^[0-9A-Z]{9}$/.test(nif)) codigos.push('2001');
  if (numserie && numserie.length > 60) codigos.push('2002');
  else if (numserie && /[^\x20-\x7E]/.test(numserie)) codigos.push('2003');
  if (fecha && !/^\d{2}-\d{2}-\d{4}$/.test(fecha)) codigos.push('2004');
  if (importe && /^[+-]?\d{13,}/.test(importe)) codigos.push('2006');
  else if (importe && !/^[+-]?\d{1,12}(\.\d{1,2})?$/.test(importe)) codigos.push('2005');

  let json: object;
  if (codigos.length) {
    json = { status: 'KO', mensaje: codigos.map((c) => ERRORES_QR[c]).join('.'), visible: 'S', crashlytics: 'N', codigo_error: codigos.join('.') };
  } else {
    const r = store.datos.registros[claveFactura(nif!, numserie!, fecha!)];
    // Supuesto: "Encontrada" solo si existe, no está anulada y el importe coincide con ImporteTotal.
    const encontrada = !!r && r.estado !== 'Anulado' && Math.round(Number(r.importeTotal) * 100) === Math.round(Number(importe) * 100);
    json = {
      status: 'OK', mensaje: encontrada ? 'Encontrada' : 'No encontrada', visible: 'N', crashlytics: 'N',
      respuesta: { resultado: encontrada ? '00' : '01', nif, numserie, fecha, importe: Number(importe).toFixed(2) },
    };
  }
  if (params.get('formato') === 'json') return { status: 200, tipo: 'application/json; charset=utf-8', body: JSON.stringify(json) };
  const j = json as { status: string; mensaje: string };
  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Cotejo de factura (simulador)</title></head>`
    + `<body><h1>${j.status === 'OK' ? esc(j.mensaje) : 'Error'}</h1><p>${esc(j.mensaje)}</p><p><small>Simulador local VERI*FACTU, no es la AEAT.</small></p></body></html>`;
  return { status: 200, tipo: 'text/html; charset=utf-8', body: html };
}
