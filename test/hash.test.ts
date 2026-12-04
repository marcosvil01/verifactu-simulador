import { describe, expect, test } from 'vitest';
import { cadenaHuella, camposAlta, camposAnulacion, huella, huellaAltaValida, variantesImporte } from '../src/hash.js';

// Ejemplos del apartado 6 de «Especificaciones técnicas para generación de la huella o hash», AEAT v0.1.2 (27/08/2024).
describe('huella: ejemplos oficiales AEAT', () => {
  const caso1 = {
    IDEmisorFactura: '89890001K', NumSerieFactura: '12345678/G33', FechaExpedicionFactura: '01-01-2024', TipoFactura: 'F1',
    CuotaTotal: '12.35', ImporteTotal: '123.45', HuellaAnterior: undefined, FechaHoraHusoGenRegistro: '2024-01-01T19:20:30+01:00',
  };

  test('caso 1: primer registro de alta', () => {
    expect(cadenaHuella(camposAlta(caso1))).toBe(
      'IDEmisorFactura=89890001K&NumSerieFactura=12345678/G33&FechaExpedicionFactura=01-01-2024&TipoFactura=F1&CuotaTotal=12.35&ImporteTotal=123.45&Huella=&FechaHoraHusoGenRegistro=2024-01-01T19:20:30+01:00');
    expect(huella(camposAlta(caso1))).toBe('3C464DAF61ACB827C65FDA19F352A4E3BDC2C640E9E9FC4CC058073F38F12F60');
  });

  test('caso 2: alta encadenada', () => {
    expect(huella(camposAlta({
      ...caso1, NumSerieFactura: '12345679/G34', FechaHoraHusoGenRegistro: '2024-01-01T19:20:35+01:00',
      HuellaAnterior: '3C464DAF61ACB827C65FDA19F352A4E3BDC2C640E9E9FC4CC058073F38F12F60',
    }))).toBe('F7B94CFD8924EDFF273501B01EE5153E4CE8F259766F88CF6ACB8935802A2B97');
  });

  test('caso 3: anulación encadenada', () => {
    expect(huella(camposAnulacion({
      IDEmisorFacturaAnulada: '89890001K', NumSerieFacturaAnulada: '12345679/G34', FechaExpedicionFacturaAnulada: '01-01-2024',
      HuellaAnterior: 'F7B94CFD8924EDFF273501B01EE5153E4CE8F259766F88CF6ACB8935802A2B97', FechaHoraHusoGenRegistro: '2024-01-01T19:20:40+01:00',
    }))).toBe('177547C0D57AC74748561D054A9CEC14B4C4EA23D1BEFD6F2E69E3A388F90C68');
  });

  test('recorta espacios al inicio y al final de cada valor (spec §3)', () => {
    expect(huella(camposAlta({ ...caso1, NumSerieFactura: '  12345678/G33 ' }))).toBe('3C464DAF61ACB827C65FDA19F352A4E3BDC2C640E9E9FC4CC058073F38F12F60');
  });

  test('los ceros a la derecha de los importes no importan (spec §3)', () => {
    expect(variantesImporte('123.1')).toEqual(['123.1', '123.10']);
    expect(variantesImporte('123.10')).toEqual(['123.10', '123.1']);
    expect(variantesImporte('5')).toEqual(['5', '5.0', '5.00']);
    const conCero = { ...caso1, CuotaTotal: '12.30' };
    expect(huellaAltaValida(conCero, huella(camposAlta({ ...caso1, CuotaTotal: '12.3' })))).toBe(true);
    expect(huellaAltaValida(conCero, huella(camposAlta({ ...caso1, CuotaTotal: '12.31' })))).toBe(false);
  });
});
