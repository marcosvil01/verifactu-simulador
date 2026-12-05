import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createHash as createHashNavegador, sha256 } from '../probador/crypto.js';

// El probador del navegador calcula la huella con su propio SHA-256 (WebCrypto es asíncrono): tiene que dar
// lo mismo que node:crypto en todas las longitudes de bloque y con texto no ASCII.
test('el SHA-256 del probador coincide con node:crypto', () => {
  const textos = ['', 'abc', 'IDEmisorFactura=89890001K&NumSerieFactura=FAC-2026-0001', 'ñandú €', 'x'.repeat(1000)];
  for (let n = 0; n < 140; n++) textos.push('a'.repeat(n));
  for (const t of textos) {
    const esperado = createHash('sha256').update(t, 'utf8').digest('hex');
    expect(createHashNavegador('sha256').update(t).digest('hex')).toBe(esperado);
  }
  expect(sha256(new Uint8Array([0xff, 0x00, 0x80])).length).toBe(32);
});

test('el probador se empaqueta sin módulos de Node y con el validador XSD al lado', { timeout: 60_000 }, async () => {
  // @ts-expect-error script de construcción en JavaScript, sin tipos
  const { construir } = await import('../scripts/build-probador.mjs');
  await construir();
  const dir = new URL('../site/probador/', import.meta.url);
  for (const f of ['index.html', 'probador.js', 'probador.css', 'xmllint-browser.mjs', 'xmllint.wasm']) expect(existsSync(new URL(f, dir)), f).toBe(true);
  const js = readFileSync(new URL('probador.js', dir), 'utf8');
  expect(js).not.toMatch(/from\s*["']node:|import\(["']node:|xml-crypto/);
  // los XSD, errores.properties y los ejemplos van dentro del paquete
  for (const f of ['SuministroInformacion.xsd', 'errores.properties', 'alta-primer-registro.xml']) expect(js).toContain(JSON.stringify(f));
});
