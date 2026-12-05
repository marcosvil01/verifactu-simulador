// Paso de la acción report: lee GET /_sim/report, lo resume en el log y en $GITHUB_STEP_SUMMARY y decide si el job falla.
import { appendFileSync } from 'node:fs';

const base = (process.env.URL_SIMULADOR || process.env.VERIFACTU_SIMULADOR_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const exigir = (process.env.EXIGIR_APTO ?? 'true').trim().toLowerCase();
const error = (msg) => { console.log(`::error title=verifactu-simulador::${msg}`); process.exit(1); };
if (exigir !== 'true' && exigir !== 'false') error(`require-apto debe ser true o false, no «${exigir}».`);

let inf;
try {
  const r = await fetch(`${base}/_sim/report`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  inf = await r.json();
} catch (e) {
  error(`No se pudo leer el informe en ${base}/_sim/report: ${e.message}. ¿Arrancaste antes marcosvil01/verifactu-simulador en este job?`);
}
if (!inf || !Array.isArray(inf.comprobaciones) || typeof inf.resultado !== 'string') error('La respuesta de /_sim/report no tiene la forma esperada.');

// Los ejemplos traen datos del SIF: sin saltos de línea (no pueden empezar un comando ::) ni marcado.
const limpio = (s) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[|<>`[\]\\*_]/g, (c) => `&#${c.charCodeAt(0)};`);
const plano = (s) => String(s ?? '').replace(/[\r\n\t]+/g, ' ');
const icono = { ok: '✅', aviso: '⚠️', fallo: '❌' };
const apto = inf.resultado === 'apto';
const t = inf.totales ?? {};
const totales = `${t.peticiones} peticiones · ${t.registros} registros: ${t.correctos} correctos, ${t.aceptadosConErrores} aceptados con errores, ${t.rechazados} rechazados.`;

const log = [`Informe de conformidad: ${apto ? '✅ apto' : '❌ no apto'}`, totales];
const md = [`## Simulador VERI*FACTU: ${apto ? '✅ apto' : '❌ no apto'}`, '', totales, '', '| | Comprobación | Nivel | Casos |', '|---|---|---|---|'];
const detalles = [];
for (const c of inf.comprobaciones) {
  log.push(`${icono[c.nivel] ?? '?'} ${plano(c.titulo)}: ${c.nivel}, ${c.total} casos`);
  md.push(`| ${icono[c.nivel] ?? ''} | ${limpio(c.titulo)} | ${limpio(c.nivel)} | ${Number(c.total) || 0} |`);
  if (c.nivel === 'ok') continue;
  for (const x of c.ejemplos ?? []) {
    log.push(`   - ${plano(x.momento)} ${plano(x.NumSerieFactura)} ${plano(x.detalle)}`);
    detalles.push(`- **${limpio(c.titulo)}**: ${limpio(x.momento)} ${limpio(x.NumSerieFactura)} ${limpio(x.detalle)}`);
  }
}
if (detalles.length) md.push('', '### Ejemplos', '', ...detalles);
md.push('', '_Lo genera el simulador a partir de lo que ha recibido; no es una certificación de la AEAT._', '');

console.log(log.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n'));
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `resultado=${apto ? 'apto' : 'no apto'}\n`);
if (!apto && exigir === 'true') error(`El informe de conformidad es «${plano(inf.resultado)}». Detalle en el resumen del job y en ${base}/_sim/report?formato=html`);
