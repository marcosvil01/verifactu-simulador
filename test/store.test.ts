import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Store } from '../src/store.js';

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
