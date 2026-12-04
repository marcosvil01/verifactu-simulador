import { readFileSync } from 'node:fs';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { validateXML } from 'xmllint-wasm';
import { SCHEMAS_DIR } from './errores.js';

const BASE = 'https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/';
export const NS = {
  env: 'http://schemas.xmlsoap.org/soap/envelope/',
  sf: `${BASE}SuministroInformacion.xsd`,
  sfR: `${BASE}RespuestaSuministro.xsd`,
  sfLRRC: `${BASE}RespuestaConsultaLR.xsd`,
} as const;

// --- Validación XSD -------------------------------------------------------------------------

const leer = (f: string) => readFileSync(new URL(f, SCHEMAS_DIR), 'utf8');
const XMLDSIG_REMOTO = 'http://www.w3.org/TR/xmldsig-core/xmldsig-core-schema.xsd';
const ESQUEMAS = {
  principal: { fileName: 'sim-soap-envelope.xsd', contents: leer('sim-soap-envelope.xsd') },
  // xmllint-wasm no hace peticiones de red: la import remota de xmldsig se apunta (solo en memoria) a la copia local.
  preload: [
    { fileName: 'SuministroInformacion.xsd', contents: leer('SuministroInformacion.xsd').replace(XMLDSIG_REMOTO, 'xmldsig-core-schema.xsd') },
    ...['SuministroLR.xsd', 'ConsultaLR.xsd', 'RespuestaSuministro.xsd', 'RespuestaConsultaLR.xsd', 'xmldsig-core-schema.xsd']
      .map((f) => ({ fileName: f, contents: leer(f) })),
  ],
};

export interface ResultadoXsd { valido: boolean; errores: string[] }

/** Valida un sobre SOAP completo: el hijo de Body debe ser un elemento global de los XSD de la AEAT. */
export async function validarSobre(xml: string): Promise<ResultadoXsd> {
  const r = await validateXML({
    xml: [{ fileName: 'peticion.xml', contents: xml }],
    schema: [ESQUEMAS.principal],
    preload: ESQUEMAS.preload,
    maxMemoryPages: 1024,
  });
  return { valido: r.valid, errores: r.errors.map((e) => e.message) };
}

// --- Lectura ---------------------------------------------------------------------------------

// Elementos repetibles en los XSD que se recorren como lista.
const LISTAS = new Set(['RegistroFactura', 'IDDestinatario', 'DetalleDesglose', 'IDFacturaRectificada', 'IDFacturaSustituida']);
const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: true,
  parseTagValue: false, // los importes se quedan como texto: "123.10" no debe convertirse en 123.1
  isArray: (nombre) => LISTAS.has(nombre),
});

export type Nodo = { [k: string]: unknown };

export function bienFormado(xml: string): true | string {
  const r = XMLValidator.validate(xml);
  return r === true ? true : r.err.msg;
}

export function parsear(xml: string): Nodo { return parser.parse(xml) as Nodo; }

/** Texto de una ruta "A/B/C" (undefined si no existe). */
export function txt(n: unknown, ruta: string): string | undefined {
  let cur: unknown = n;
  for (const p of ruta.split('/')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Nodo)[p];
  }
  return cur == null || typeof cur === 'object' ? undefined : String(cur);
}

export function nodo(n: unknown, ruta: string): Nodo | undefined {
  let cur: unknown = n;
  for (const p of ruta.split('/')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Nodo)[p];
  }
  return cur != null && typeof cur === 'object' ? (cur as Nodo) : undefined;
}

// --- Escritura -------------------------------------------------------------------------------

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** <p:nombre>texto</p:nombre>, o nada si el valor es undefined. */
export function el(p: string, nombre: string, valor: string | undefined): string {
  return valor === undefined ? '' : `<${p}:${nombre}>${esc(valor)}</${p}:${nombre}>`;
}

/**
 * Serializa un nodo leído con parsear() conservando el orden de los hijos.
 * prefijoHijos decide el prefijo de cada hijo según su nombre y profundidad.
 */
export function serializar(nombre: string, valor: unknown, prefijo: string, prefijoHijos: (hijo: string, prof: number) => string, prof = 0): string {
  if (Array.isArray(valor)) return valor.map((v) => serializar(nombre, v, prefijo, prefijoHijos, prof)).join('');
  if (valor !== null && typeof valor === 'object') {
    const hijos = Object.entries(valor as Nodo)
      .map(([k, v]) => serializar(k, v, prefijoHijos(k, prof + 1), prefijoHijos, prof + 1)).join('');
    return `<${prefijo}:${nombre}>${hijos}</${prefijo}:${nombre}>`;
  }
  return el(prefijo, nombre, valor == null ? '' : String(valor));
}

export const sobre = (cuerpo: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="${NS.env}"><env:Header/><env:Body>${cuerpo}</env:Body></env:Envelope>`;

export const fault = (faultcode: 'env:Client' | 'env:Server', faultstring: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="${NS.env}"><env:Body><env:Fault><faultcode>${faultcode}</faultcode><faultstring>${esc(faultstring)}</faultstring></env:Fault></env:Body></env:Envelope>`;
