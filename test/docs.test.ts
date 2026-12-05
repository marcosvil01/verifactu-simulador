import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

// site/docs/ y site/guia/ se generan desde README.md y docs/guia.md: si alguien cambia uno de ellos (o la nav y el pie de
// site/index.html) sin ejecutar `pnpm docs`, este test falla.
test('las páginas de documentación y guía están al día con su Markdown', () => {
  const r = spawnSync(process.execPath, ['scripts/build-docs.mjs', '--check'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
});
