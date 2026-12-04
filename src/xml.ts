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
  const r = await validar([{ fileName: 'peticion.xml', contents: xml }]);
  return { valido: r.valid, errores: r.errors.map((e) => e.message) };
}

// Cada validación arranca un worker de xmllint: se limita cuántas corren a la vez.
const MAX_VALIDACIONES = 4;
let activas = 0;
const esperando: (() => void)[] = [];
async function validar(xml: { fileName: string; contents: string }[]) {
  if (activas >= MAX_VALIDACIONES) await new Promise<void>((r) => esperando.push(r)); else activas++;
  try {
    return await validateXML({ xml, schema: [ESQUEMAS.principal], preload: ESQUEMAS.preload, maxMemoryPages: 1024 });
  } finally {
    const siguiente = esperando.shift();
    if (siguiente) siguiente(); else activas--; // el hueco pasa directamente al siguiente en espera
  }
}

const RE_REGISTRO = /<(?:[\w.-]+:)?RegistroFactura\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?RegistroFactura\s*>/g;
// RegistroFactura mínimo y válido, para comprobar el resto del sobre (Cabecera) por separado.
const SONDA = `<lr:RegistroFactura xmlns:lr="${BASE}SuministroLR.xsd" xmlns:sf="${BASE}SuministroInformacion.xsd"><sf:RegistroAnulacion><sf:IDVersion>1.0</sf:IDVersion>`
  + '<sf:IDFactura><sf:IDEmisorFacturaAnulada>A00000000</sf:IDEmisorFacturaAnulada><sf:NumSerieFacturaAnulada>X</sf:NumSerieFacturaAnulada><sf:FechaExpedicionFacturaAnulada>01-01-2025</sf:FechaExpedicionFacturaAnulada></sf:IDFactura>'
  + '<sf:Encadenamiento><sf:PrimerRegistro>S</sf:PrimerRegistro></sf:Encadenamiento><sf:SistemaInformatico><sf:NombreRazon>X</sf:NombreRazon><sf:NIF>A00000000</sf:NIF>'
  + '<sf:NombreSistemaInformatico>X</sf:NombreSistemaInformatico><sf:IdSistemaInformatico>XX</sf:IdSistemaInformatico><sf:Version>1</sf:Version><sf:NumeroInstalacion>1</sf:NumeroInstalacion>'
  + '<sf:TipoUsoPosibleSoloVerifactu>S</sf:TipoUsoPosibleSoloVerifactu><sf:TipoUsoPosibleMultiOT>N</sf:TipoUsoPosibleMultiOT><sf:IndicadorMultiplesOT>N</sf:IndicadorMultiplesOT></sf:SistemaInformatico>'
  + '<sf:FechaHoraHusoGenRegistro>2025-01-01T00:00:00+01:00</sf:FechaHoraHusoGenRegistro><sf:TipoHuella>01</sf:TipoHuella><sf:Huella>X</sf:Huella></sf:RegistroAnulacion></lr:RegistroFactura>';

/**
 * Validaciones y errores §3.1: un error sintáctico dentro de un registro rechaza solo ese registro.
 * Valida la Cabecera (con una sonda) y cada RegistroFactura en su propio sobre, en una sola llamada.
 * Devuelve índice -> campo de los registros con valores incorrectos, o null si hay algún error
 * estructural (falta o sobra un elemento), en la Cabecera o no reconocido: entonces se rechaza el envío.
 */
const CAMPOS_IDFACTURA = new Set([
  'IDEmisorFactura', 'NumSerieFactura', 'FechaExpedicionFactura',
  'IDEmisorFacturaAnulada', 'NumSerieFacturaAnulada', 'FechaExpedicionFacturaAnulada',
]);

export async function camposIncorrectosPorRegistro(xml: string): Promise<Map<number, string> | null> {
  const bloques = [...xml.matchAll(RE_REGISTRO)];
  if (bloques.length === 0 || bloques.length > 1000) return null;
  const ini = bloques[0].index, ult = bloques[bloques.length - 1], fin = ult.index + ult[0].length;
  const con = (registro: string) => xml.slice(0, ini) + registro + xml.slice(fin);
  const r = await validar([
    { fileName: 'cabecera.xml', contents: con(SONDA) },
    ...bloques.map((b, i) => ({ fileName: `r${i}.xml`, contents: con(b[0]) })),
  ]);
  const campos = new Map<number, string>();
  for (const e of r.errors) {
    const i = /^r(\d+)\.xml$/.exec(e.loc?.fileName ?? '');
    const campo = /^Schemas validity error : Element '(?:\{[^}]*\})?([^']+)': (?:\[facet |'.*' is not a valid value)/.exec(e.message);
    // A bad value in IDFactura would be echoed in the response line and break RespuestaSuministro.xsd.
    if (!i || !campo || CAMPOS_IDFACTURA.has(campo[1])) return null;
    if (!campos.has(Number(i[1]))) campos.set(Number(i[1]), campo[1]);
  }
  return campos.size ? campos : null;
}

// --- Lectura ---------------------------------------------------------------------------------

// Elementos repetibles en los XSD que se recorren como lista.
const LISTAS = new Set(['RegistroFactura', 'IDDestinatario', 'DetalleDesglose', 'IDFacturaRectificada', 'IDFacturaSustituida']);
const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: true,
  parseTagValue: false, // los importes se quedan como texto: "123.10" no debe convertirse en 123.1
  htmlEntities: true, // decodifica &#45; / &#x2D; (las DOCTYPE se rechazan antes de llegar aquí)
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
