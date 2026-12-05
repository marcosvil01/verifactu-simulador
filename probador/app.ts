// Probador de la web: el simulador entero (src/simulador.ts) corriendo en el navegador, sin servidor.
// scripts/build-probador.mjs lo empaqueta en site/probador/probador.js.
import ejemplos from 'virtual:ejemplos';
import { crearSimulador, RUTA_QR, RUTA_QR_NOVF, RUTA_REQUERIMIENTO, RUTA_SOAP, RUTA_VALIDACION_NOVF, type Respuesta, type Simulador } from '../src/simulador.js';

interface Ejemplo { grupo: string; nombre: string; metodo: string; ruta: string; cuerpo?: string; nota: string }

const EJEMPLOS: Ejemplo[] = [
  { grupo: 'VERI*FACTU', nombre: 'Alta del primer registro', metodo: 'POST', ruta: RUTA_SOAP, cuerpo: ejemplos['alta-primer-registro.xml'],
    nota: 'FAC-2026-0001 con PrimerRegistro=S. Envíala dos veces y la segunda sale duplicada (3000).' },
  { grupo: 'VERI*FACTU', nombre: 'Alta encadenada', metodo: 'POST', ruta: RUTA_SOAP, cuerpo: ejemplos['alta-encadenada.xml'],
    nota: 'FAC-2026-0002, encadenada a la 0001. Envíala después del primer registro; si cambias un importe, la huella deja de coincidir (2000).' },
  { grupo: 'VERI*FACTU', nombre: 'Anulación', metodo: 'POST', ruta: RUTA_SOAP, cuerpo: ejemplos['anulacion.xml'],
    nota: 'Anula FAC-2026-0002. Sin el alta antes, sale 3002 (registro inexistente).' },
  { grupo: 'VERI*FACTU', nombre: 'Consulta', metodo: 'POST', ruta: RUTA_SOAP, cuerpo: ejemplos['consulta.xml'],
    nota: 'Los registros guardados del obligado 89890001K.' },
  { grupo: 'VERI*FACTU', nombre: 'Cotejo del QR', metodo: 'GET', ruta: `${RUTA_QR}?nif=89890001K&numserie=FAC-2026-0001&fecha=01-12-2026&importe=121.00&formato=json`,
    nota: '«Encontrada» si ya enviaste el primer registro; si no, «No encontrada».' },
  { grupo: 'NO VERI*FACTU', nombre: '1. La AEAT abre un requerimiento', metodo: 'POST', ruta: '/_sim/requerimientos', cuerpo: '{"ref":"REQ2026001"}',
    nota: 'Da de alta la referencia REQ2026001, como si la AEAT la hubiera enviado.' },
  { grupo: 'NO VERI*FACTU', nombre: '2. El SIF remite sus registros', metodo: 'POST', ruta: RUTA_REQUERIMIENTO, cuerpo: ejemplos['requerimiento.xml'],
    nota: 'Con RefRequerimiento=REQ2026001 y FinRequerimiento=S. Sin el paso 1 sale 4122. El registro no lleva firma: la línea lo avisa.' },
  { grupo: 'NO VERI*FACTU', nombre: 'Validar un registro (ValRegistroNoVF)', metodo: 'POST', ruta: RUTA_VALIDACION_NOVF, cuerpo: ejemplos['registro-noverifactu.xml'],
    nota: 'El ejemplo sin firmar de la AEAT. Se valida sin guardarlo.' },
  { grupo: 'NO VERI*FACTU', nombre: 'Cotejo del QR NO VERI*FACTU', metodo: 'GET', ruta: `${RUTA_QR_NOVF}?nif=89890001K&numserie=12345678-G33&fecha=01-09-2024&importe=241.4&formato=json`,
    nota: 'Siempre «No contrastable», como la AEAT.' },
  { grupo: 'Simulador', nombre: 'Registros guardados', metodo: 'GET', ruta: '/_sim/records', nota: 'Lo que el simulador ha guardado de VerifactuSOAP.' },
  { grupo: 'Simulador', nombre: 'Requerimientos', metodo: 'GET', ruta: '/_sim/requerimientos', nota: 'Requerimientos abiertos y lo recibido en cada uno.' },
  { grupo: 'Simulador', nombre: 'Informe en JSON', metodo: 'GET', ruta: '/_sim/report', nota: 'El mismo informe que ves abajo, como lo lee un test.' },
];

const FALLOS: Record<string, string> = {
  http: '{"type":"http","status":503}',
  fault: '{"type":"soap-fault","faultstring":"Servicio no disponible"}',
  error: '{"type":"error","code":1100}',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ejemplo = $<HTMLSelectElement>('pb-ejemplo');
const metodo = $<HTMLSelectElement>('pb-metodo');
const ruta = $<HTMLInputElement>('pb-ruta');
const cuerpo = $<HTMLTextAreaElement>('pb-cuerpo');
const nota = $('pb-nota');
const fallo = $<HTMLSelectElement>('pb-fallo');
const espera = $<HTMLSelectElement>('pb-espera');
const enviar = $<HTMLButtonElement>('pb-enviar');
const estado = $('pb-estado');
const respuesta = $('pb-respuesta');
const resultado = $('pb-resultado');
const resumen = $('pb-resumen');
const filas = $('pb-filas');

let sim: Simulador = nuevo();
function nuevo() { return crearSimulador({ tiempoEspera: Number(espera.value) }); }

// --- lista de ejemplos, por grupos
for (const grupo of new Set(EJEMPLOS.map((e) => e.grupo))) {
  const og = document.createElement('optgroup');
  og.label = grupo;
  EJEMPLOS.forEach((e, i) => { if (e.grupo === grupo) og.append(new Option(e.nombre, String(i))); });
  ejemplo.append(og);
}
function cargar() {
  const e = EJEMPLOS[Number(ejemplo.value)];
  metodo.value = e.metodo;
  ruta.value = e.ruta;
  cuerpo.value = (e.cuerpo ?? '').replace(/\r\n/g, '\n');
  cuerpo.disabled = e.metodo === 'GET';
  nota.textContent = e.nota;
}
ejemplo.addEventListener('change', cargar);
metodo.addEventListener('change', () => { cuerpo.disabled = metodo.value === 'GET' || metodo.value === 'DELETE'; });
cargar();

// --- enviar
const tipoDe = (r: string) => (r.startsWith('/_sim/') && !r.startsWith('/_sim/eventos') ? 'application/json' : 'text/xml; charset=UTF-8');

async function pedir(m: string, r: string, body = ''): Promise<Respuesta> {
  return sim.atender({ method: m, url: r, contentType: tipoDe(r), body });
}

enviar.addEventListener('click', async () => {
  enviar.disabled = true;
  estado.textContent = 'Enviando…';
  estado.dataset.tono = '';
  try {
    const r = ruta.value.trim() || '/';
    if (fallo.value) {
      await pedir('POST', '/_sim/faults', FALLOS[fallo.value]);
      fallo.value = '';
    }
    const res = await pedir(metodo.value, r, cuerpo.disabled ? '' : cuerpo.value);
    estado.textContent = `${res.status} · ${res.tipo.split(';')[0]}`;
    estado.dataset.tono = res.status < 300 ? 'ok' : res.status < 500 ? 'aviso' : 'fallo';
    respuesta.textContent = bonito(res);
  } catch (e) {
    estado.textContent = 'Error del probador';
    estado.dataset.tono = 'fallo';
    respuesta.textContent = e instanceof Error ? e.message : String(e);
  } finally {
    enviar.disabled = false;
    await informe();
  }
});

$('pb-reiniciar').addEventListener('click', async () => {
  sim = nuevo();
  estado.textContent = 'Simulador reiniciado';
  estado.dataset.tono = '';
  respuesta.textContent = 'Envía una petición para ver la respuesta.';
  await informe();
});
espera.addEventListener('change', () => $('pb-reiniciar').click());

/** XML con una etiqueta por línea; JSON y texto tal cual. */
function bonito(r: Respuesta): string {
  if (!/xml/.test(r.tipo)) return r.body;
  let nivel = 0;
  return r.body.replace(/>\s*</g, '>\n<').split('\n').map((l) => {
    if (/^<\//.test(l)) nivel--;
    const linea = '  '.repeat(Math.max(nivel, 0)) + l;
    if (/^<[^!?/][^>]*[^/]>$/.test(l) && !/<\//.test(l)) nivel++;
    return linea;
  }).join('\n');
}

// --- informe de conformidad
interface Comprobacion { titulo: string; nivel: 'ok' | 'aviso' | 'fallo'; total: number; explicacion: string }
interface InformeJson { resultado: string; totales: { peticiones: number; registros: number; correctos: number; aceptadosConErrores: number; rechazados: number }; comprobaciones: Comprobacion[] }

async function informe() {
  const i = JSON.parse((await pedir('GET', '/_sim/report')).body) as InformeJson;
  resultado.textContent = i.resultado;
  resultado.dataset.tono = i.resultado === 'apto' ? 'ok' : 'fallo';
  const t = i.totales;
  resumen.textContent = `${t.peticiones} peticiones a VerifactuSOAP · ${t.registros} registros: ${t.correctos} correctos, ${t.aceptadosConErrores} aceptados con errores, ${t.rechazados} rechazados.`;
  filas.replaceChildren(...i.comprobaciones.map((c) => {
    const tr = document.createElement('tr');
    tr.dataset.nivel = c.nivel;
    const nivel = document.createElement('td');
    nivel.textContent = { ok: 'ok', aviso: 'aviso', fallo: 'fallo' }[c.nivel];
    const titulo = document.createElement('td');
    titulo.textContent = c.titulo;
    titulo.title = c.explicacion;
    const total = document.createElement('td');
    total.textContent = String(c.total);
    tr.append(nivel, titulo, total);
    return tr;
  }));
}
void informe();
