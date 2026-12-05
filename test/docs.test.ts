import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

// site/docs/index.html se genera desde README.md: si alguien cambia el README (o la nav y el pie de
// site/index.html) sin ejecutar `pnpm docs`, este test falla.
test('la página de documentación está al día con el README', () => {
  const r = spawnSync(process.execPath, ['scripts/build-docs.mjs', '--check'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
});
