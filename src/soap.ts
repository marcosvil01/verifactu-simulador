import { randomBytes } from 'node:crypto';
import { enCenso, nifValido, nombreCoincide, type Censo } from './censo.js';
import { err, type ErrorAeat } from './errores.js';
import { camposAnulacion, cadenaHuella, camposAlta, huella, huellaAltaValida, type DatosAlta } from './hash.js';
import { resumenFirma, verificarFirma } from './firma.js';
import { numerosDeSerie, type Informe, type LineaRequerimiento } from './informe.js';
import type { Reloj } from './reloj.js';
import { anotarRegistros, claveFactura, MAX_HUELLAS_CADENA, Store, type EstadoGuardado, type Registro, type Requerimiento } from './store.js';
import {
  bienFormado, buscarElementos, camposIncorrectosPorRegistro, el, elementosAutonomos, fault, NS, nodo, parsear, registrosAutonomos, serializar, sobre, txt,
  validarDocumento, validarSobre, type Nodo,
} from './xml.js';

export interface Respuesta { status: number; body: string }
/**
 * forzar: devuelve (y consume) el código de error inyectado; solo se llama en RegFactuSistemaFacturacion.
 * reloj: hora simulada (por defecto la real). censo: censo simulado (sin él no se comprueban NIF). informe: informe de conformidad.
 * requerimiento: la petición llega a RequerimientoSOAP (sistemas NO VERI*FACTU) en lugar de a VerifactuSOAP.
 */
export interface OpcionesSoap { tiempoEspera: number; forzar?: () => number | undefined; reloj?: Reloj; censo?: Censo; informe?: Informe; requerimiento?: boolean }

const faultAeat = (e: ErrorAeat, detalle = '') =>
  ({ status: 500, body: fault('env:Client', `Codigo[${e.codigo}].${e.texto}${detalle ? ` ${detalle}` : ''}`) });

/** Fecha y hora actual en el huso de los servidores de la AEAT (Europe/Madrid). */
export function ahoraMadrid(d = new Date()): { iso: string; ymd: string } {
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
  }).formatToParts(d);
  const p = Object.fromEntries(partes.map((x) => [x.type, x.value]));
  const offset = p.timeZoneName.replace('GMT', '') || '+00:00';
  return { iso: `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}`, ymd: `${p.year}${p.month}${p.day}` };
}

/** "dd-mm-aaaa" -> "aaaammdd", o null si la fecha no existe (31-02-2025). */
function ymd(fecha: string): string | null {
  const [d, m, a] = fecha.split('-').map(Number);
  const f = new Date(Date.UTC(a, m - 1, d));
  return f.getUTCDate() === d && f.getUTCMonth() === m - 1 ? fecha.slice(6) + fecha.slice(3, 5) + fecha.slice(0, 2) : null;
}

const csv = () => [...randomBytes(16)].map((b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 36]).join('');
const centimos = (v: string | undefined) => Math.round(Number(v ?? 0) * 100);
const recortar = (s: string | undefined, n: number) => (s && s.length > n ? s.slice(0, n) : s);

// --- Entrada ---------------------------------------------------------------------------------

export async function procesarSoap(xml: string, store: Store, opts: OpcionesSoap): Promise<Respuesta> {
  const ahora = opts.reloj?.ahora() ?? new Date();
  /** Rechazo del envío entero decidido por el simulador (los inyectados no pasan por aquí): cuenta en el informe. */
  const rechazar = (e: ErrorAeat, detalle = '') => {
    if (opts.requerimiento) opts.informe?.requerimientoRechazado(e.codigo, ahora, detalle); else opts.informe?.envioRechazado(e.codigo, ahora, detalle);
    return faultAeat(e, detalle);
  };
  if (!xml.trim()) return rechazar(err(4138));
  // Sin DTD: nada de entidades externas ni expansión exponencial (los mensajes de la AEAT no llevan DOCTYPE).
  if (/<!DOCTYPE/i.test(xml)) return rechazar(err(4103), 'No se admite DOCTYPE.');
  const wf = bienFormado(xml);
  if (wf !== true) return rechazar(err(4103), wf);
  const xsd = await validarSobre(xml);
  let incorrectos = new Map<number, string>();
  if (!xsd.valido) {
    const parseo = xsd.errores.find((e) => e.startsWith('parser error'));
    if (parseo) return rechazar(err(4103), parseo);
    const porRegistro = await camposIncorrectosPorRegistro(xml);
    if (!porRegistro) return rechazar(err(4102), xsd.errores.slice(0, 3).join(' | '));
    incorrectos = porRegistro;
  }

  const body = nodo(parsear(xml), 'Envelope/Body') ?? {};
  if (body.RegFactuSistemaFacturacion) {
    const codigo = opts.forzar?.();
    const forzado = codigo === undefined ? undefined : err(codigo);
    if (forzado?.categoria === 'envio') {
      opts.informe?.falloInyectado(`error ${forzado.codigo}`, numerosDeSerie(xml), ahora, opts.requerimiento);
      return faultAeat(forzado);
    }
    const peticion = body.RegFactuSistemaFacturacion as Nodo;
    const cabecera = rechazoCabecera(peticion.Cabecera as Nodo, opts.censo, opts.requerimiento ? store : undefined);
    if (cabecera) return rechazar(err(cabecera.codigo), cabecera.detalle);
    return registrar(peticion, store, { ...opts, ahora }, incorrectos, forzado, xml);
  }
  // El puerto sfRequerimiento del WSDL solo tiene RegFactuSistemaFacturacion.
  if (body.ConsultaFactuSistemaFacturacion && !opts.requerimiento) return consultar(body.ConsultaFactuSistemaFacturacion as Nodo, store);
  return { status: 500, body: fault('env:Client', 'Operación no soportada por este servicio') };
}

// --- RegFactuSistemaFacturacion --------------------------------------------------------------

const refRequerimiento = (cab: Nodo) => txt(cab, 'RemisionRequerimiento/RefRequerimiento')?.trim();

/**
 * Bloques de remisión (Validaciones y errores §3.1.1, puntos 3 a 5) y censo simulado.
 * req: almacén del simulador si la petición llega a RequerimientoSOAP. El orden entre 4127, 4125, 4133 y 4122 es simulado.
 * El 4104 por nombre y el 4116 / 4117 por letra de control son códigos simulados: la AEAT no publica qué código da en cada caso.
 */
function rechazoCabecera(cab: Nodo, censo: Censo | undefined, req?: Store): { codigo: number; detalle: string } | undefined {
  if (!req && nodo(cab, 'RemisionRequerimiento')) return { codigo: 4126, detalle: '' };
  if (req) {
    if ('RemisionVoluntaria' in cab) return { codigo: 4127, detalle: '' }; // puede llegar vacío: <RemisionVoluntaria/>
    const ref = refRequerimiento(cab);
    if (!ref) return { codigo: 4125, detalle: ref === '' ? '[simulador] RefRequerimiento vacía.' : '' }; // vacía: el XSD la admite (sin minLength); se trata como ausente
    if (!/^[A-Za-z0-9]+$/.test(ref)) return { codigo: 4133, detalle: '' };
    if (!req.requerimiento(ref)) return { codigo: 4122, detalle: '[simulador] La referencia no existe: dala de alta con POST /_sim/requerimientos.' };
  }
  if (!censo) return undefined;
  const nif = txt(cab, 'ObligadoEmision/NIF')!, rep = txt(cab, 'Representante/NIF');
  if (!nifValido(nif)) return { codigo: 4116, detalle: '[simulador] Letra o dígito de control incorrecto.' };
  if (!enCenso(censo, nif)) return { codigo: 4104, detalle: '[simulador] El NIF no está en el censo simulado.' };
  if (!nombreCoincide(censo, nif, txt(cab, 'ObligadoEmision/NombreRazon'))) {
    return { codigo: 4104, detalle: `[simulador] NombreRazon no coincide con el censo simulado: ${censo.get(nif.toUpperCase())}.` };
  }
  if (rep === undefined) return undefined;
  if (!nifValido(rep)) return { codigo: 4117, detalle: '[simulador] Letra o dígito de control incorrecto.' };
  if (!enCenso(censo, rep)) return { codigo: 4123, detalle: '' };
  if (!nombreCoincide(censo, rep, txt(cab, 'Representante/NombreRazon'))) return { codigo: 4124, detalle: '' };
  return undefined;
}

interface Linea {
  id: { IDEmisorFactura: string; NumSerieFactura: string; FechaExpedicionFactura: string };
  op: { TipoOperacion: 'Alta' | 'Anulacion'; Subsanacion?: string; RechazoPrevio?: string; SinRegistroPrevio?: string };
  refExterna?: string;
  estado: 'Correcto' | 'AceptadoConErrores' | 'Incorrecto';
  error?: ErrorAeat;
  detalle?: string;
  duplicado?: Registro;
  /** Diagnóstico propio del simulador (firma): va en DescripcionErrorRegistro sin cambiar estado ni código. */
  nota?: string;
}

/** sinHistorial: cada registro es nuevo (requerimiento, SWeb §10; validación ValRegistroNoVF): sin 3000 ni 3002. */
interface Contexto { store: Store; nif: string; hoy: string; csv: string; idPeticion: string; nifPresentador: string; ts: string; censo?: Censo; sinHistorial?: boolean }

/**
 * Requerimiento (Validaciones y errores §4.3.2): los errores de negocio se admiten salvo los de identificación de NIF o IDOtro.
 * Simulado: la AEAT no publica la lista; se consideran de identificación los códigos cuyo texto oficial menciona NIF o IDOtro.
 */
const admisibleEnRequerimiento = (e: ErrorAeat) => e.categoria === 'rechazo' && e.codigo !== 1100 && !/\bNIF\b|IDOtro/i.test(e.texto);

function registrar(peticion: Nodo, store: Store, opts: OpcionesSoap & { ahora: Date }, incorrectos: Map<number, string>, forzado: ErrorAeat | undefined, xml: string): Respuesta {
  const cab = peticion.Cabecera as Nodo;
  const madrid = ahoraMadrid(opts.ahora);
  const nif = txt(cab, 'ObligadoEmision/NIF')!;
  const ref = opts.requerimiento ? refRequerimiento(cab)! : undefined;
  const req: Requerimiento | undefined = ref ? store.requerimiento(ref) : undefined;
  // Requerimiento: almacén aparte (SWeb §6.6). Ningún registro previo y solo la cadena de este requerimiento.
  const almacen = req ? Object.assign(new Store(), { datos: { registros: {}, cadenas: req.cadenas, secuencia: 0, requerimientos: {} } }) : store;
  const ctx: Contexto = {
    store: almacen, nif, hoy: madrid.ymd, csv: csv(), ts: madrid.iso, censo: opts.censo, sinHistorial: !!req,
    idPeticion: `${opts.ahora.getTime()}${String(store.siguiente()).padStart(6, '0')}`,
    nifPresentador: txt(cab, 'Representante/NIF') ?? nif,
  };
  const tiempoEspera = opts.tiempoEspera;
  const crudos = req ? registrosAutonomos(xml) : [];
  const firmas: Array<Pick<LineaRequerimiento, 'firma' | 'notaFirma' | 'admitido'>> = [];

  const lineas = (peticion.RegistroFactura as Nodo[]).map((rf, i) => {
    const campo = incorrectos.get(i);
    const reg = nodo(rf, 'RegistroAlta') ?? nodo(rf, 'RegistroAnulacion') ?? {};
    let linea: Linea, aplicar: ((l: Linea) => void) | undefined;
    if (campo) linea = lineaValorIncorrecto(rf, campo);
    else ({ linea, aplicar } = nodo(rf, 'RegistroAlta') ? evaluarAlta(reg, ctx) : evaluarAnulacion(reg, ctx));
    if (aplicar && forzado?.categoria === 'rechazo') Object.assign(linea, { estado: 'Incorrecto', error: forzado, detalle: undefined, duplicado: undefined });
    else if (aplicar && forzado?.categoria === 'aviso' && linea.estado !== 'Incorrecto') Object.assign(linea, { estado: 'AceptadoConErrores', error: forzado, detalle: undefined });
    const admitido = !!req && !forzado && linea.estado === 'Incorrecto' && !!linea.error && admisibleEnRequerimiento(linea.error);
    if (admitido) linea.estado = 'AceptadoConErrores';
    if (aplicar && linea.estado !== 'Incorrecto') aplicar(linea);
    if (req) {
      const crudo = crudos[i] ?? '';
      const d = mismaFactura(crudo, linea.id) ? verificarFirma(crudo, { nifs: [nif, linea.id.IDEmisorFactura], fecha: txt(reg, 'FechaHoraHusoGenRegistro') })
        : { estado: 'no valida' as const, problemas: ['no se ha podido localizar en el sobre el texto firmado de este registro (su IDFactura no coincide).'], avisos: [] };
      linea.nota = resumenFirma(d) || undefined;
      firmas.push({ firma: d.estado, notaFirma: linea.nota ?? '', admitido });
    }
    return linea;
  });

  const lineasInforme = lineas.map((l) => ({
    factura: claveFactura(l.id.IDEmisorFactura, l.id.NumSerieFactura, l.id.FechaExpedicionFactura), NumSerieFactura: l.id.NumSerieFactura,
    tipo: l.op.TipoOperacion, subsanacion: l.op.Subsanacion === 'S', estado: l.estado, codigo: l.error?.codigo,
  }));
  if (req) {
    const trasCierre = req.cerrado !== undefined;
    req.envios++;
    if (trasCierre) req.enviosTrasCierre++;
    else if (txt(cab, 'RemisionRequerimiento/FinRequerimiento') === 'S') req.cerrado = ctx.ts;
    anotarRegistros(req, lineas.map((l, i) => ({
      ...l.id, TipoOperacion: l.op.TipoOperacion, estado: l.estado, codigoError: l.error?.codigo, firma: firmas[i].firma, timestamp: ctx.ts,
    })));
    store.guardar();
    opts.informe?.requerimiento({
      momento: opts.ahora, ref: ref!, fin: req.cerrado !== undefined, trasCierre, forzado: forzado !== undefined,
      lineas: lineasInforme.map((l, i) => ({ ...l, ...firmas[i] })),
    });
  } else {
    store.guardar();
    const primero = peticion.RegistroFactura as Nodo[];
    const reg0 = nodo(primero[0], 'RegistroAlta') ?? nodo(primero[0], 'RegistroAnulacion') ?? {};
    opts.informe?.envio({
      momento: opts.ahora, sif: claveCadena(reg0, nif), tiempoEspera, forzado: forzado !== undefined,
      incidencia: txt(cab, 'RemisionVoluntaria/Incidencia') === 'S', lineas: lineasInforme,
    });
  }

  const estados = new Set(lineas.map((l) => l.estado));
  const estadoEnvio = estados.size === 1 && estados.has('Correcto') ? 'Correcto'
    : estados.size === 1 && estados.has('Incorrecto') ? 'Incorrecto' : 'ParcialmenteCorrecto';
  const cuerpo = `<sfR:RespuestaRegFactuSistemaFacturacion xmlns:sfR="${NS.sfR}" xmlns:sf="${NS.sf}">`
    + (estadoEnvio === 'Incorrecto' ? '' : el('sfR', 'CSV', ctx.csv))
    + `<sfR:DatosPresentacion>${el('sf', 'NIFPresentador', ctx.nifPresentador)}${el('sf', 'TimestampPresentacion', ctx.ts)}</sfR:DatosPresentacion>`
    + serializar('Cabecera', cab, 'sfR', () => 'sf')
    + el('sfR', 'TiempoEsperaEnvio', String(tiempoEspera))
    + el('sfR', 'EstadoEnvio', estadoEnvio)
    + lineas.map((l) => lineaXml(l)).join('')
    + '</sfR:RespuestaRegFactuSistemaFacturacion>';
  return { status: 200, body: sobre(cuerpo) };
}

/** El texto en el que se verifica la firma es el del registro de la línea (mismo IDFactura). */
function mismaFactura(crudo: string, id: Linea['id']): boolean {
  const doc = parsear(crudo), alta = nodo(doc, 'RegistroAlta'), r = alta ?? nodo(doc, 'RegistroAnulacion'), s = alta ? '' : 'Anulada';
  return txt(r, `IDFactura/IDEmisorFactura${s}`) === id.IDEmisorFactura && txt(r, `IDFactura/NumSerieFactura${s}`) === id.NumSerieFactura
    && txt(r, `IDFactura/FechaExpedicionFactura${s}`) === id.FechaExpedicionFactura;
}

/** Registro que no cumple el XSD en el valor de un campo: Incorrecto 1100, sin validación de negocio. */
function lineaValorIncorrecto(rf: Nodo, campo: string): Linea {
  const alta = nodo(rf, 'RegistroAlta'), reg = alta ?? nodo(rf, 'RegistroAnulacion') ?? {};
  const sufijo = alta ? '' : 'Anulada';
  const v = (ruta: string) => (ruta.endsWith(campo) ? undefined : txt(reg, ruta)); // no repetir en la respuesta el valor inválido
  const e = err(1100);
  return {
    id: {
      IDEmisorFactura: txt(reg, `IDFactura/IDEmisorFactura${sufijo}`) ?? '',
      NumSerieFactura: txt(reg, `IDFactura/NumSerieFactura${sufijo}`) ?? '',
      FechaExpedicionFactura: txt(reg, `IDFactura/FechaExpedicionFactura${sufijo}`) ?? '',
    },
    op: alta ? { TipoOperacion: 'Alta', Subsanacion: v('Subsanacion'), RechazoPrevio: v('RechazoPrevio') }
      : { TipoOperacion: 'Anulacion', RechazoPrevio: v('RechazoPrevio'), SinRegistroPrevio: v('SinRegistroPrevio') },
    refExterna: v('RefExterna'),
    estado: 'Incorrecto',
    error: { ...e, texto: e.texto.replace(/\.$/, `: ${campo}`) },
  };
}

const ESTADO_DUPLICADO: Record<EstadoGuardado, string> = { Correcto: 'Correcta', AceptadoConErrores: 'AceptadaConErrores', Anulado: 'Anulada' };

/** RespuestaLinea (RespuestaSuministro.xsd) o RespuestaValidacion (RespuestaValRegistNoVeriFactu.xsd): mismo contenido. */
function lineaXml(l: Linea, p = 'sfR', etiqueta = 'RespuestaLinea'): string {
  const dup = l.duplicado;
  const descripcion = [l.error && l.error.texto + (l.detalle ? ` ${l.detalle}` : ''), l.nota].filter(Boolean).join(' ');
  return `<${p}:${etiqueta}>`
    + `<${p}:IDFactura>${el('sf', 'IDEmisorFactura', l.id.IDEmisorFactura)}${el('sf', 'NumSerieFactura', l.id.NumSerieFactura)}${el('sf', 'FechaExpedicionFactura', l.id.FechaExpedicionFactura)}</${p}:IDFactura>`
    + `<${p}:Operacion>${el('sf', 'TipoOperacion', l.op.TipoOperacion)}${el('sf', 'Subsanacion', l.op.Subsanacion)}${el('sf', 'RechazoPrevio', l.op.RechazoPrevio)}${el('sf', 'SinRegistroPrevio', l.op.SinRegistroPrevio)}</${p}:Operacion>`
    + el(p, 'RefExterna', l.refExterna)
    + el(p, 'EstadoRegistro', l.estado)
    + el(p, 'CodigoErrorRegistro', l.error?.codigo.toString())
    + (descripcion ? el(p, 'DescripcionErrorRegistro', recortar(descripcion, 1500)) : '')
    + (dup ? '<sfR:RegistroDuplicado>'
      + el('sf', 'IdPeticionRegistroDuplicado', dup.idPeticion)
      + el('sf', 'EstadoRegistroDuplicado', ESTADO_DUPLICADO[dup.estado])
      + el('sf', 'CodigoErrorRegistro', dup.codigoError?.toString())
      + el('sf', 'DescripcionErrorRegistro', recortar(dup.descripcionError, 500))
      + '</sfR:RegistroDuplicado>' : '')
    + `</${p}:${etiqueta}>`;
}

type Evaluacion = { linea: Linea; aplicar: (l: Linea) => void };
type Aviso = { codigo: number; detalle?: string };

/** Clave de la cadena: NIF obligado + productor + IdSistemaInformatico + NumeroInstalacion. */
function claveCadena(reg: Nodo, nif: string): string {
  const si = nodo(reg, 'SistemaInformatico');
  return [nif, txt(si, 'NIF') ?? txt(si, 'IDOtro/ID'), txt(si, 'IdSistemaInformatico'), txt(si, 'NumeroInstalacion')].join('|');
}

/**
 * Avisos de encadenamiento (2007, 2002, 2003, 2008) y actualización del último eslabón recibido.
 * Cuenta todo registro que llega a validación de negocio, también los rechazados: siguen en la cadena del SIF.
 */
function avisosCadena(reg: Nodo, ctx: Contexto, propio: Linea['id'], huellaPropia: string): Aviso[] {
  const clave = claveCadena(reg, ctx.nif);
  const cadena = ctx.store.datos.cadenas[clave];
  if (cadena?.huellas.includes(huellaPropia)) return []; // reenvío de un registro ya recibido: no es un eslabón nuevo
  const previo = cadena?.ultimo;
  ctx.store.datos.cadenas[clave] = { ...cadena, ultimo: { ...propio, Huella: huellaPropia }, huellas: [...(cadena?.huellas ?? []), huellaPropia].slice(-MAX_HUELLAS_CADENA) };
  const avisos: Aviso[] = [];
  if (txt(reg, 'Encadenamiento/PrimerRegistro') === 'S' && cadena?.aceptados) avisos.push({ codigo: 2007 });
  const ant = nodo(reg, 'Encadenamiento/RegistroAnterior');
  if (!ant) return avisos;
  const h = txt(ant, 'Huella') ?? '';
  if (h.length !== 64) avisos.push({ codigo: 2002 });
  else if (!/^[0-9A-F]{64}$/.test(h)) avisos.push({ codigo: 2003 });
  else if (h === huellaPropia) avisos.push({ codigo: 2008 });
  else if (previo && (previo.Huella !== h || previo.IDEmisorFactura !== txt(ant, 'IDEmisorFactura')
    || previo.NumSerieFactura !== txt(ant, 'NumSerieFactura') || previo.FechaExpedicionFactura !== txt(ant, 'FechaExpedicionFactura'))) {
    // shortcut: la AEAT no publica un código para "RegistroAnterior no es el último registro"; se simula con 2003.
    avisos.push({ codigo: 2003, detalle: `[simulador] RegistroAnterior no coincide con el último registro recibido de este SIF: IDEmisorFactura=${previo.IDEmisorFactura}, NumSerieFactura=${previo.NumSerieFactura}, FechaExpedicionFactura=${previo.FechaExpedicionFactura}, Huella=${previo.Huella}` });
  }
  return avisos;
}

function marcarAceptado(reg: Nodo, ctx: Contexto): void {
  const cadena = ctx.store.datos.cadenas[claveCadena(reg, ctx.nif)];
  if (cadena) cadena.aceptados = true;
}

function resultado(linea: Linea, rechazo: number | undefined, avisos: Aviso[]): Linea {
  if (rechazo !== undefined) return { ...linea, estado: 'Incorrecto', error: err(rechazo) };
  const a = avisos[0];
  return a ? { ...linea, estado: 'AceptadoConErrores', error: err(a.codigo), detalle: a.detalle } : { ...linea, estado: 'Correcto' };
}

function evaluarAlta(alta: Nodo, ctx: Contexto): Evaluacion {
  const id = {
    IDEmisorFactura: txt(alta, 'IDFactura/IDEmisorFactura')!,
    NumSerieFactura: txt(alta, 'IDFactura/NumSerieFactura')!,
    FechaExpedicionFactura: txt(alta, 'IDFactura/FechaExpedicionFactura')!,
  };
  const subs = txt(alta, 'Subsanacion'), rp = txt(alta, 'RechazoPrevio');
  const base: Linea = { id, op: { TipoOperacion: 'Alta', Subsanacion: subs, RechazoPrevio: rp }, refExterna: txt(alta, 'RefExterna'), estado: 'Correcto' };
  const clave = claveFactura(id.IDEmisorFactura, id.NumSerieFactura, id.FechaExpedicionFactura);
  const previo = ctx.sinHistorial ? undefined : ctx.store.datos.registros[clave]; // cada registro es nuevo: ni en el mismo envío hay duplicados
  const declarada = txt(alta, 'Huella') ?? '';
  const datos: DatosAlta = {
    ...id, TipoFactura: txt(alta, 'TipoFactura')!, CuotaTotal: txt(alta, 'CuotaTotal')!, ImporteTotal: txt(alta, 'ImporteTotal')!,
    HuellaAnterior: txt(alta, 'Encadenamiento/RegistroAnterior/Huella'), FechaHoraHusoGenRegistro: txt(alta, 'FechaHoraHusoGenRegistro')!,
  };

  // Rechazos (Validaciones y errores §3.1.3 y anexo 6.1)
  const tipo = datos.TipoFactura, esR = tipo.startsWith('R'), tr = txt(alta, 'TipoRectificativa');
  const fecha = ymd(id.FechaExpedicionFactura);
  const subsanacion = subs === 'S' && rp !== 'X'; // alta de subsanación: el registro debe existir
  const emitida = txt(alta, 'EmitidaPorTerceroODestinatario'), tercero = nodo(alta, 'Tercero');
  const detallesF2 = (nodo(alta, 'Desglose')?.DetalleDesglose ?? []) as Nodo[];
  const f2SobreLimite = tipo === 'F2' && !txt(alta, 'NumRegistroAcuerdoFacturacion') && txt(alta, 'FacturaSinIdentifDestinatarioArt61d') !== 'S'
    && detallesF2.reduce((s, d) => s + centimos(txt(d, 'BaseImponibleOimporteNoSujeto')) + centimos(txt(d, 'CuotaRepercutida')), 0) > 301000;
  const macrodato = Math.abs(centimos(datos.ImporteTotal)) >= 10000000000;
  // Censo simulado: 1193 es el código de Destinatarios; para Tercero la AEAT tiene 1109 y 1110 con el mismo texto (se usa 1110, simulado).
  const fueraDeCenso = (n: Nodo | undefined) => {
    const nifN = txt(n, 'NIF');
    return ctx.censo !== undefined && nifN !== undefined && (!nifValido(nifN) || !enCenso(ctx.censo, nifN) || !nombreCoincide(ctx.censo, nifN, txt(n, 'NombreRazon')));
  };
  const destinatarioFuera = ((nodo(alta, 'Destinatarios')?.IDDestinatario ?? []) as Nodo[]).some(fueraDeCenso);
  const rechazo =
    id.IDEmisorFactura !== ctx.nif ? 1108
    : /[^\x20-\x7E]|["'<>=]/.test(id.NumSerieFactura) ? 1130
    : !fecha ? 1105
    : fecha > ctx.hoy ? 1112
    : fecha < '20241028' ? 1152
    : txt(alta, 'FacturaSimplificadaArt7273') === 'S' && !['F1', 'F3', 'R1', 'R2', 'R3', 'R4'].includes(tipo) ? 1183
    : txt(alta, 'FacturaSinIdentifDestinatarioArt61d') === 'S' && !['F2', 'R5'].includes(tipo) ? 1185
    : txt(alta, 'Macrodato') === 'S' && !macrodato ? 1138
    : macrodato && txt(alta, 'Macrodato') !== 'S' ? 1139
    : tercero && !emitida ? 1155
    : tercero && emitida === 'D' ? 1159
    : emitida === 'T' && !tercero ? 1186
    : emitida === 'D' && !nodo(alta, 'Destinatarios') ? 1158
    : emitida === 'T' && txt(tercero, 'NIF') === id.IDEmisorFactura ? 1188
    : destinatarioFuera ? 1193
    : fueraDeCenso(tercero) ? 1110
    : f2SobreLimite ? 1150
    : esR && !tr ? 1114
    : !esR && tr ? 1115
    : nodo(alta, 'FacturasSustituidas') && tipo !== 'F3' ? 1116
    : !esR && nodo(alta, 'FacturasRectificadas') ? 1117
    : tr === 'S' && !nodo(alta, 'ImporteRectificacion') ? 1118
    : tr !== 'S' && nodo(alta, 'ImporteRectificacion') ? 1119
    : ['F2', 'R5'].includes(tipo) && nodo(alta, 'Destinatarios') ? 1190
    : !['F2', 'R5'].includes(tipo) && !nodo(alta, 'Destinatarios') ? 1189
    : rp === 'X' && subs !== 'S' ? 1153
    : rp === 'S' && subs !== 'S' ? 1161
    : !subsanacion && previo ? 3000
    : subsanacion && !previo && !ctx.sinHistorial ? 3002
    : undefined;

  // Avisos (errores admisibles, §4.3.1): se registran como AceptadoConErrores
  const avisos: Aviso[] = [];
  if (!huellaAltaValida(datos, declarada)) {
    avisos.push({ codigo: 2000, detalle: `[simulador] Huella esperada ${huella(camposAlta(datos))} para la cadena: ${cadenaHuella(camposAlta(datos))}` });
  }
  const detalles = (nodo(alta, 'Desglose')?.DetalleDesglose ?? []) as Nodo[];
  if (!detalles.some((d) => ['03', '05', '06', '08', '09'].includes(txt(d, 'ClaveRegimen') ?? ''))) {
    const cuotas = detalles.reduce((s, d) => s + centimos(txt(d, 'CuotaRepercutida')) + centimos(txt(d, 'CuotaRecargoEquivalencia')), 0);
    const bases = detalles.reduce((s, d) => s + centimos(txt(d, 'BaseImponibleOimporteNoSujeto')), 0);
    if (Math.abs(centimos(datos.ImporteTotal) - (bases + cuotas)) > 1000) avisos.push({ codigo: 2005 });
    if (Math.abs(centimos(datos.CuotaTotal) - cuotas) > 1000) avisos.push({ codigo: 2006 });
  }
  avisos.push(...avisosCadena(alta, ctx, id, declarada));

  const linea = resultado(base, rechazo, avisos);
  if (rechazo === 3000) linea.duplicado = previo;
  return {
    linea,
    aplicar: (l) => {
      marcarAceptado(alta, ctx);
      ctx.store.datos.registros[clave] = {
        ...id, estado: l.estado === 'Correcto' ? 'Correcto' : 'AceptadoConErrores',
        codigoError: l.error?.codigo, descripcionError: l.error?.texto,
        alta, importeTotal: datos.ImporteTotal,
        csv: ctx.csv, idPeticion: ctx.idPeticion, nifPresentador: ctx.nifPresentador, timestamp: ctx.ts,
      };
    },
  };
}

function evaluarAnulacion(an: Nodo, ctx: Contexto): Evaluacion {
  const id = {
    IDEmisorFactura: txt(an, 'IDFactura/IDEmisorFacturaAnulada')!,
    NumSerieFactura: txt(an, 'IDFactura/NumSerieFacturaAnulada')!,
    FechaExpedicionFactura: txt(an, 'IDFactura/FechaExpedicionFacturaAnulada')!,
  };
  const srp = txt(an, 'SinRegistroPrevio');
  const base: Linea = { id, op: { TipoOperacion: 'Anulacion', RechazoPrevio: txt(an, 'RechazoPrevio'), SinRegistroPrevio: srp }, refExterna: txt(an, 'RefExterna'), estado: 'Correcto' };
  const clave = claveFactura(id.IDEmisorFactura, id.NumSerieFactura, id.FechaExpedicionFactura);
  const previo = ctx.sinHistorial ? undefined : ctx.store.datos.registros[clave];
  const declarada = txt(an, 'Huella') ?? '';

  // Anexo 6.2: anulación normal exige registro previo; "sin registro previo" exige que no exista.
  const rechazo = id.IDEmisorFactura !== ctx.nif ? 1108 : srp === 'S' ? (previo ? 3000 : undefined) : previo || ctx.sinHistorial ? undefined : 3002;

  const avisos: Aviso[] = [];
  const campos = camposAnulacion({
    IDEmisorFacturaAnulada: id.IDEmisorFactura, NumSerieFacturaAnulada: id.NumSerieFactura, FechaExpedicionFacturaAnulada: id.FechaExpedicionFactura,
    HuellaAnterior: txt(an, 'Encadenamiento/RegistroAnterior/Huella'), FechaHoraHusoGenRegistro: txt(an, 'FechaHoraHusoGenRegistro')!,
  });
  if (huella(campos) !== declarada) avisos.push({ codigo: 2000, detalle: `[simulador] Huella esperada ${huella(campos)} para la cadena: ${cadenaHuella(campos)}` });
  avisos.push(...avisosCadena(an, ctx, id, declarada));

  const linea = resultado(base, rechazo, avisos);
  if (rechazo === 3000) linea.duplicado = previo;
  return {
    linea,
    aplicar: (l) => {
      marcarAceptado(an, ctx);
      ctx.store.datos.registros[clave] = {
        ...id, ...previo, estado: 'Anulado',
        codigoError: l.error?.codigo, descripcionError: l.error?.texto,
        csv: ctx.csv, idPeticion: ctx.idPeticion, nifPresentador: ctx.nifPresentador, timestamp: ctx.ts,
      };
    },
  };
}

// --- ValRegistroNoVF -------------------------------------------------------------------------

/**
 * Servicio de validación de registros «No VERI*FACTU» (doc. 0.2): valida un RegistroAlta o RegistroAnulacion (formato y
 * negocio) sin guardar nada y sin comprobar la firma. Inferido: el documento no dice si va en sobre SOAP o suelto (sus
 * ejemplos van sueltos); se aceptan las dos formas y se responde igual que llegó. Simulado: reglas de negocio de VERI*FACTU
 * (doc. 0.2 §3: los errores de negocio rechazan), sin las que necesitan registros previos (3000, 3002, cadena).
 */
export async function validarRegistroNoVF(xml: string, opts: { reloj?: Reloj; censo?: Censo } = {}): Promise<Respuesta> {
  const soap = /^\s*(?:<\?xml[^>]*\?>\s*)?<(?:[\w.-]+:)?Envelope\b/.test(xml);
  const responder = (cuerpo: string) => {
    const r = `<sfVR:RespuestaValContenidoFactuSistemaFacturacion xmlns:sfVR="${NS.sfVR}" xmlns:sf="${NS.sf}">${cuerpo}</sfVR:RespuestaValContenidoFactuSistemaFacturacion>`;
    return { status: 200, body: soap ? sobre(r) : `<?xml version="1.0" encoding="UTF-8"?>${r}` };
  };
  // Formato del ejemplo de §6.2.3.1: «Código[4102]. El XML no cumple el esquema. Falta informar campo obligatorio.: IDVersion».
  const errorFormato = (e: ErrorAeat, detalle = '') =>
    responder(el('sfVR', 'DescripcionErrorFormatoXML', recortar(`Código[${e.codigo}]. ${e.texto}${detalle ? `: ${detalle}` : ''}`, 1500)));
  if (!xml.trim()) return errorFormato(err(4138));
  if (/<!DOCTYPE/i.test(xml)) return errorFormato(err(4103), 'No se admite DOCTYPE.');
  const wf = bienFormado(xml);
  if (wf !== true) return errorFormato(err(4103), wf);

  let registro = xml;
  if (soap) {
    const hijos = buscarElementos(xml, (_, padre) => padre === 'Body', 1);
    if (hijos.length !== 1) return errorFormato(err(4102), 'Body debe traer un solo elemento: RegistroAlta o RegistroAnulacion.');
    registro = elementosAutonomos(xml, hijos)[0];
  }
  const xsd = await validarDocumento(registro, 'registro');
  if (!xsd.valido) return errorFormato(err(xsd.errores.some((e) => e.startsWith('parser error')) ? 4103 : 4102), xsd.errores.slice(0, 3).join(' | '));
  const doc = parsear(registro);
  const alta = nodo(doc, 'RegistroAlta'), anulacion = nodo(doc, 'RegistroAnulacion');
  if (!alta && !anulacion) return errorFormato(err(4102), 'La raíz debe ser RegistroAlta o RegistroAnulacion.');

  const madrid = ahoraMadrid(opts.reloj?.ahora() ?? new Date());
  const ctx: Contexto = {
    store: new Store(), hoy: madrid.ymd, csv: '', ts: '', idPeticion: '', nifPresentador: '', censo: opts.censo, sinHistorial: true,
    // Sin Cabecera no hay ObligadoEmision: el emisor del propio registro (así no aplica el 1108).
    nif: alta ? txt(alta, 'IDFactura/IDEmisorFactura')! : txt(anulacion, 'IDFactura/IDEmisorFacturaAnulada')!,
  };
  const { linea } = alta ? evaluarAlta(alta, ctx) : evaluarAnulacion(anulacion!, ctx);
  return responder(lineaXml(linea, 'sfVR', 'RespuestaValidacion'));
}

// --- ConsultaFactuSistemaFacturacion ---------------------------------------------------------

// Orden de RespuestaDatosRegistroFacturacionType (RespuestaConsultaLR.xsd).
const ORDEN_DATOS = ['NombreRazonEmisor', 'RefExterna', 'Subsanacion', 'RechazoPrevio', 'SinRegistroPrevio', 'GeneradoPor', 'Generador',
  'TipoFactura', 'TipoRectificativa', 'FacturasRectificadas', 'FacturasSustituidas', 'ImporteRectificacion', 'FechaOperacion',
  'DescripcionOperacion', 'FacturaSimplificadaArt7273', 'FacturaSinIdentifDestinatarioArt61d', 'Macrodato', 'EmitidaPorTerceroODestinatario',
  'Tercero', 'Destinatarios', 'Cupon', 'Desglose', 'CuotaTotal', 'ImporteTotal', 'Encadenamiento', 'SistemaInformatico',
  'FechaHoraHusoGenRegistro', 'NumRegistroAcuerdoFacturacion', 'IdAcuerdoSistemaInformatico', 'TipoHuella', 'Huella'];
// Hijos de tipos anónimos declarados en RespuestaConsultaLR.xsd: van en su espacio de nombres, no en sf.
const HIJOS_LRRC = new Set(['PrimerRegistro', 'RegistroAnterior', 'IDFacturaRectificada', 'IDFacturaSustituida', 'IDDestinatario']);

function consultar(c: Nodo, store: Store): Respuesta {
  const nifObligado = txt(c, 'Cabecera/ObligadoEmision/NIF');
  const nifDestinatario = txt(c, 'Cabecera/Destinatario/NIF');
  const ejercicio = txt(c, 'FiltroConsulta/PeriodoImputacion/Ejercicio')!;
  const periodo = txt(c, 'FiltroConsulta/PeriodoImputacion/Periodo')!;
  const numSerie = txt(c, 'FiltroConsulta/NumSerieFactura');
  const mostrarNombre = txt(c, 'DatosAdicionalesRespuesta/MostrarNombreRazonEmisor') === 'S';
  const mostrarSistema = txt(c, 'DatosAdicionalesRespuesta/MostrarSistemaInformatico') === 'S';

  const encontrados = Object.values(store.datos.registros).filter((r) =>
    r.FechaExpedicionFactura.slice(6) === ejercicio && r.FechaExpedicionFactura.slice(3, 5) === periodo
    && (numSerie === undefined || r.NumSerieFactura === numSerie)
    && (nifObligado ? r.IDEmisorFactura === nifObligado
      : ((nodo(r.alta, 'Destinatarios')?.IDDestinatario ?? []) as Nodo[]).some((d) => txt(d, 'NIF') === nifDestinatario)));

  const prefijo = (hijo: string, prof: number) => (prof === 1 && HIJOS_LRRC.has(hijo) ? 'sfLRRC' : 'sf');
  const registros = encontrados.map((r) => {
    const datos = ORDEN_DATOS
      .filter((k) => r.alta?.[k] !== undefined && (k !== 'NombreRazonEmisor' || mostrarNombre) && (k !== 'SistemaInformatico' || mostrarSistema))
      .map((k) => serializar(k, r.alta![k], 'sfLRRC', prefijo)).join('');
    return '<sfLRRC:RegistroRespuestaConsultaFactuSistemaFacturacion>'
      + `<sfLRRC:IDFactura>${el('sf', 'IDEmisorFactura', r.IDEmisorFactura)}${el('sf', 'NumSerieFactura', r.NumSerieFactura)}${el('sf', 'FechaExpedicionFactura', r.FechaExpedicionFactura)}</sfLRRC:IDFactura>`
      + `<sfLRRC:DatosRegistroFacturacion>${datos}</sfLRRC:DatosRegistroFacturacion>`
      + `<sfLRRC:DatosPresentacion>${el('sf', 'NIFPresentador', r.nifPresentador)}${el('sf', 'TimestampPresentacion', r.timestamp)}${el('sf', 'IdPeticion', r.idPeticion)}</sfLRRC:DatosPresentacion>`
      + `<sfLRRC:EstadoRegistro>${el('sfLRRC', 'TimestampUltimaModificacion', r.timestamp)}${el('sfLRRC', 'EstadoRegistro', r.estado)}`
      + `${el('sfLRRC', 'CodigoErrorRegistro', r.codigoError?.toString())}${el('sfLRRC', 'DescripcionErrorRegistro', recortar(r.descripcionError, 500))}</sfLRRC:EstadoRegistro>`
      + '</sfLRRC:RegistroRespuestaConsultaFactuSistemaFacturacion>';
  });

  const cuerpo = `<sfLRRC:RespuestaConsultaFactuSistemaFacturacion xmlns:sfLRRC="${NS.sfLRRC}" xmlns:sf="${NS.sf}">`
    + serializar('Cabecera', c.Cabecera, 'sfLRRC', () => 'sf')
    + `<sfLRRC:PeriodoImputacion>${el('sfLRRC', 'Ejercicio', ejercicio)}${el('sfLRRC', 'Periodo', periodo)}</sfLRRC:PeriodoImputacion>`
    + el('sfLRRC', 'IndicadorPaginacion', 'N')
    + el('sfLRRC', 'ResultadoConsulta', registros.length ? 'ConDatos' : 'SinDatos')
    + registros.join('')
    + '</sfLRRC:RespuestaConsultaFactuSistemaFacturacion>';
  return { status: 200, body: sobre(cuerpo) };
}
