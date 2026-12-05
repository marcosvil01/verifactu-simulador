import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { anotarRegistros, nuevoRequerimiento, Store, type RegistroRequerimiento } from '../src/store.js';

const fichero = () => join(mkdtempSync(join(tmpdir(), 'vf-store-')), 'datos.json');

test('guarda de forma atómica (fichero temporal + rename)', () => {
  const f = fichero();
  const s = new Store(f);
  s.siguiente();
  s.guardar();
  expect(existsSync(`${f}.tmp`)).toBe(false);
  expect(JSON.parse(readFileSync(f, 'utf8')).secuencia).toBe(1);
});

test('fichero truncado o ajeno -> error claro al cargar', () => {
  const truncado = fichero();
  writeFileSync(truncado, '{"registros": {');
  expect(() => new Store(truncado)).toThrow(/no es un estado válido del simulador/);
  const ajeno = fichero();
  writeFileSync(ajeno, '{"foo": 1}');
  expect(() => new Store(ajeno)).toThrow(/no es un estado válido del simulador/);
});

test('ficheros sin requerimientos (versiones anteriores) se cargan; los requerimientos se guardan aparte de los registros', () => {
  const antiguo = fichero();
  writeFileSync(antiguo, '{"registros": {}, "cadenas": {}, "secuencia": 3}');
  const s = new Store(antiguo);
  expect(s.datos.requerimientos).toEqual({});
  s.datos.requerimientos.REQ1 = nuevoRequerimiento('2026-12-01T00:00:00.000Z');
  s.guardar();
  expect(new Store(antiguo).requerimiento('REQ1')).toMatchObject({ envios: 0, registros: [] });
  expect(new Store(antiguo).requerimiento('toString')).toBeUndefined();
});

test('registros por requerimiento con tope: el resto solo se cuenta', () => {
  const req = nuevoRequerimiento('2026-12-01T00:00:00.000Z');
  const r = (n: number) => Array.from({ length: n }, (_, i): RegistroRequerimiento => ({
    IDEmisorFactura: 'A', NumSerieFactura: String(i), FechaExpedicionFactura: '01-12-2026', TipoOperacion: 'Alta', estado: 'Correcto', firma: 'ausente', timestamp: '',
  }));
  anotarRegistros(req, r(3), 5);
  anotarRegistros(req, r(4), 5);
  expect(req.registros).toHaveLength(5);
  expect(req.noGuardados).toBe(2);
  anotarRegistros(req, r(1), 5);
  expect(req.noGuardados).toBe(3);
});
