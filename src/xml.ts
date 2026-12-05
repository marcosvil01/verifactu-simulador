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
  sfVR: `${BASE}RespuestaValRegistNoVeriFactu.xsd`,
} as const;

// --- Validación XSD -------------------------------------------------------------------------

const leer = (f: string) => readFileSync(new URL(f, SCHEMAS_DIR), 'utf8');
const XMLDSIG_REMOTO = 'http://www.w3.org/TR/xmldsig-core/xmldsig-core-schema.xsd';
// xmllint-wasm no hace peticiones de red: la import remota de xmldsig se apunta (solo en memoria) a la copia local.
const local = (f: string) => ({ fileName: f, contents: leer(f).replace(XMLDSIG_REMOTO, 'xmldsig-core-schema.xsd') });
const SUMINISTRO = local('SuministroInformacion.xsd'), XMLDSIG = local('xmldsig-core-schema.xsd');
/** Esquema principal y los que importa, por tipo de documento. */
const ESQUEMAS = {
  sobre: {
    schema: local('sim-soap-envelope.xsd'),
    preload: [SUMINISTRO, XMLDSIG, ...['SuministroLR.xsd', 'ConsultaLR.xsd', 'RespuestaSuministro.xsd', 'RespuestaConsultaLR.xsd'].map(local)],
  },
  /** RegistroAlta o RegistroAnulacion sueltos (servicio ValRegistroNoVF, doc. 0.2 §7.2). */
  registro: { schema: SUMINISTRO, preload: [XMLDSIG] },
  respuestaValidacion: { schema: local('RespuestaValRegistNoVeriFactu.xsd'), preload: [SUMINISTRO, XMLDSIG] },
  evento: { schema: local('EventosSIF.xsd'), preload: [XMLDSIG] },
};
export type TipoDocumento = keyof typeof ESQUEMAS;

export interface ResultadoXsd { valido: boolean; errores: string[] }

/** Valida un sobre SOAP completo: el hijo de Body debe ser un elemento global de los XSD de la AEAT. */
export async function validarSobre(xml: string): Promise<ResultadoXsd> {
  return validarDocumento(xml, 'sobre');
}

/** Valida un documento cuya raíz es un elemento global del esquema de ese tipo. */
export async function validarDocumento(xml: string, tipo: TipoDocumento): Promise<ResultadoXsd> {
  const r = await validar([{ fileName: 'peticion.xml', contents: xml }], tipo);
  return { valido: r.valid, errores: r.errors.map((e) => e.message) };
}

// Cada validación arranca un worker de xmllint: se limita cuántas corren a la vez.
const MAX_VALIDACIONES = 4;
let activas = 0;
const esperando: (() => void)[] = [];
export async function validar(xml: { fileName: string; contents: string }[], tipo: TipoDocumento = 'sobre') {
  if (activas >= MAX_VALIDACIONES) await new Promise<void>((r) => esperando.push(r)); else activas++;
  try {
    const e = ESQUEMAS[tipo];
    return await validateXML({ xml, schema: [e.schema], preload: e.preload, maxMemoryPages: 1024 });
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

// --- Elementos como documento propio -------------------------------------------------------------

// Comentarios, CDATA e instrucciones se saltan; el resto es una etiqueta (con atributos entre comillas que pueden llevar '>').
const RE_ETIQUETA = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([^\s/>!?]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const RE_XMLNS = /\sxmlns(?::([\w.-]+))?\s*=\s*("[^"]*"|'[^']*')/g;
// shortcut: solo mira los prefijos de los elementos, no los de atributos (los registros de la AEAT no llevan atributos con prefijo).
const prefijo = (nombre: string) => (nombre.includes(':') ? nombre.split(':')[0] : '');

type Ambito = Map<string, string>;

/** Aplica una etiqueta a la pila de declaraciones xmlns en vigor; enApertura recibe el prefijo del elemento y si está declarado. */
function paso(pila: Ambito[], m: RegExpMatchArray, enApertura?: (prefijo: string, declarado: boolean) => void): void {
  if (m[2] === undefined) return;
  if (m[1]) { if (pila.length > 1) pila.pop(); return; }
  const actual = new Map(pila[pila.length - 1]);
  for (const d of m[3].matchAll(RE_XMLNS)) actual.set(d[1] ?? '', d[2]);
  enApertura?.(prefijo(m[2]), actual.has(prefijo(m[2])));
  if (!m[4]) pila.push(actual);
}

/**
 * Texto de cada elemento xml[ini, fin) como documento autónomo, tal cual llega (los bytes firmados no se tocan),
 * con las declaraciones xmlns que hereda de sus antepasados y usa sin declarar añadidas a su etiqueta de apertura.
 * Así se verifica una firma hecha sobre el registro suelto (especificación de firma §5) aunque llegue dentro de un sobre.
 * rangos en orden y sin solaparse: el XML se recorre una sola vez (1000 registros en 8 MB no deben ser cuadráticos).
 */
export function elementosAutonomos(xml: string, rangos: Array<[number, number]>): string[] {
  const heredadas: Ambito[] = [], pila: Ambito[] = [new Map()];
  let k = 0;
  for (const m of xml.matchAll(RE_ETIQUETA)) {
    while (k < rangos.length && m.index >= rangos[k][0]) heredadas[k++] = pila[pila.length - 1];
    if (k === rangos.length) break;
    paso(pila, m);
  }
  while (k < rangos.length) heredadas[k++] = pila[pila.length - 1];
  return rangos.map(([ini, fin], i) => {
    const el = xml.slice(ini, fin), propia: Ambito[] = [new Map()], faltan = new Set<string>();
    for (const m of el.matchAll(RE_ETIQUETA)) paso(propia, m, (p, declarado) => { if (!declarado && heredadas[i].has(p)) faltan.add(p); });
    const extra = [...faltan].map((p) => ` xmlns${p ? `:${p}` : ''}=${heredadas[i].get(p)}`).join('');
    return el.replace(/^<[^\s/>!?]+/, (nombre) => nombre + extra);
  });
}

const sinPrefijo = (nombre: string) => nombre.slice(nombre.indexOf(':') + 1);

/**
 * Rangos [ini, fin) de los elementos con es(nombre local, nombre local del padre), sin contar los anidados en uno ya
 * encontrado. Una sola pasada lineal que salta comentarios, CDATA e instrucciones; para al pasar de max.
 * El XML debe estar bien formado (bienFormado) antes de llamarla.
 */
export function buscarElementos(xml: string, es: (nombre: string, padre: string | undefined) => boolean, max = Infinity): Array<[number, number]> {
  const pila: string[] = [], rangos: Array<[number, number]> = [];
  let abierto = -1, ini = 0; // profundidad del elemento encontrado que sigue abierto
  for (const m of xml.matchAll(RE_ETIQUETA)) {
    if (m[2] === undefined) continue;
    if (m[1]) {
      pila.pop();
      if (pila.length === abierto) { rangos.push([ini, m.index + m[0].length]); abierto = -1; }
    } else {
      if (abierto < 0 && es(sinPrefijo(m[2]), pila[pila.length - 1])) {
        if (m[4]) rangos.push([m.index, m.index + m[0].length]);
        else { abierto = pila.length; ini = m.index; }
      }
      if (!m[4]) pila.push(sinPrefijo(m[2]));
    }
    if (rangos.length > max) break;
  }
  return rangos;
}

/** RegistroAlta / RegistroAnulacion de cada RegistroFactura del sobre, como documentos autónomos y en orden. */
export function registrosAutonomos(xml: string): string[] {
  const rangos = buscarElementos(xml, (n, padre) => padre === 'RegistroFactura' && (n === 'RegistroAlta' || n === 'RegistroAnulacion'));
  return elementosAutonomos(xml, rangos).map((r) => r.trimEnd());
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
