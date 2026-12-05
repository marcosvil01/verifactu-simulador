// Informe de conformidad: lo que el simulador ha visto hacer al SIF desde el último reset (no existe en la AEAT).

export type Nivel = 'ok' | 'aviso' | 'fallo';
export interface Ejemplo { momento: string; NumSerieFactura?: string; detalle: string }
export interface Comprobacion { id: string; titulo: string; nivel: Nivel; total: number; ejemplos: Ejemplo[]; explicacion: string }

export interface LineaInforme {
  factura: string; NumSerieFactura: string; tipo: 'Alta' | 'Anulacion'; subsanacion: boolean;
  estado: 'Correcto' | 'AceptadoConErrores' | 'Incorrecto'; codigo?: number;
}
export interface EnvioInforme {
  momento: Date; sif: string; tiempoEspera: number; incidencia: boolean; forzado: boolean; lineas: LineaInforme[];
}

const MAX_EJEMPLOS = 5;
const MAX_PENDIENTES = 10000;

/** id, título, nivel si hay casos, explicación. El orden es el del informe. */
const COMPROBACIONES: Array<[string, string, Nivel, string]> = [
  ['controlFlujo', 'Control de flujo (TiempoEsperaEnvio)', 'fallo',
    'Envío del mismo SIF y obligado antes de que pase el TiempoEsperaEnvio de la respuesta anterior, con menos de 1000 registros (Orden HAC/1177/2024, art. 16.2).'],
  ['huella', 'Huella incorrecta (2000)', 'fallo', 'La huella declarada no coincide con la recalculada por el simulador.'],
  ['cadena', 'Encadenamiento (2002, 2003, 2007, 2008)', 'fallo', 'RegistroAnterior mal formado, distinto del último registro recibido, igual al propio, o PrimerRegistro repetido.'],
  ['envioRechazado', 'Envíos rechazados enteros (SOAP Fault)', 'fallo', 'XML mal formado, fuera del XSD, vacío o con la cabecera rechazada (41xx). No incluye los fallos inyectados.'],
  ['importes', 'Importes que no cuadran (2005, 2006)', 'aviso', 'ImporteTotal o CuotaTotal no cuadran con el desglose.'],
  ['rechazos', 'Registros rechazados', 'aviso', 'Registros Incorrecto por validaciones de negocio (1xxx), sin contar duplicados ni anulaciones de inexistentes.'],
  ['sinSubsanar', 'Rechazos sin subsanar', 'aviso', 'Registros rechazados que después no se aceptaron con un alta nueva o de subsanación.'],
  ['duplicados', 'Altas duplicadas (3000)', 'aviso', 'Alta de una factura que ya estaba registrada: el SIF reenvió sin consultar antes (ConsultaFactu).'],
  ['anulacionesInexistentes', 'Anulaciones o subsanaciones de registros inexistentes (3002)', 'aviso', 'Se pidió anular o subsanar un registro que el simulador no tiene.'],
];

/** Comprobaciones NO VERI*FACTU (RequerimientoSOAP): solo salen si hubo alguna petición de requerimiento. */
const COMPROBACIONES_NVF: Array<[string, string, Nivel, string]> = [
  ['nvfEnvioRechazado', 'Requerimiento: envíos rechazados enteros (SOAP Fault)', 'fallo', 'XML mal formado, fuera del XSD o con la cabecera rechazada (4122, 4125, 4127, 4133, 41xx).'],
  ['nvfHuella', 'Requerimiento: huella incorrecta (2000)', 'fallo', 'La huella declarada no coincide con la recalculada por el simulador.'],
  ['nvfCadena', 'Requerimiento: encadenamiento (2002, 2003, 2007, 2008)', 'fallo', 'RegistroAnterior mal formado, distinto del último recibido en el mismo requerimiento, igual al propio, o PrimerRegistro repetido.'],
  ['nvfFirma', 'Requerimiento: firma XAdES ausente o no válida', 'fallo', 'Diagnóstico del simulador (la AEAT no publica cómo valida la firma ni un código de error): firma obligatoria fuera de VERI*FACTU (Orden HAC/1177/2024, art. 14; especificación de firma v0.1.5).'],
  ['nvfRechazos', 'Requerimiento: registros rechazados (NIF o IDOtro)', 'aviso', 'Únicos rechazos por validación de negocio en un requerimiento (Validaciones y errores §4.3.2), más los valores fuera del XSD (1100).'],
  ['nvfAdmisibles', 'Requerimiento: errores de negocio admitidos', 'aviso', 'Validaciones de negocio que en VERI*FACTU rechazarían el registro y en un requerimiento se admiten (AceptadoConErrores).'],
  ['nvfTrasCierre', 'Requerimiento: envíos después de FinRequerimiento=S', 'aviso', 'Simulado: la AEAT no documenta qué pasa con un envío posterior al cierre; el simulador lo acepta y lo anota aquí.'],
  ['nvfSinCerrar', 'Requerimiento: sin FinRequerimiento=S', 'aviso', 'Requerimientos con envíos cuyo último envío aún no ha marcado FinRequerimiento=S (SWeb, anexo III).'],
];

export interface LineaRequerimiento extends LineaInforme { firma: 'valida' | 'no valida' | 'ausente'; notaFirma: string; admitido: boolean }
export interface EnvioRequerimiento { momento: Date; ref: string; fin: boolean; trasCierre: boolean; forzado: boolean; lineas: LineaRequerimiento[] }

const CADENA = new Set([2002, 2003, 2007, 2008]);

/**
 * NumSerieFactura de los registros de una petición que no se procesa (fallo inyectado). Sin validar el XML.
 * Solo dentro de IDFactura (el de RegistroAnterior es otro registro); interior acotado para que no sea cuadrático.
 */
export function numerosDeSerie(xml: string): string[] {
  return [...xml.matchAll(/<(?:[\w.-]+:)?IDFactura>([\s\S]{0,2000}?)<\/(?:[\w.-]+:)?IDFactura>/g)]
    .map((m) => /<(?:[\w.-]+:)?NumSerieFactura(?:Anulada)?>([^<]{1,60})</.exec(m[1])?.[1])
    .filter((n): n is string => n !== undefined)
    .slice(0, 1000);
}

export class Informe {
  private totales = { peticiones: 0, registros: 0, correctos: 0, aceptadosConErrores: 0, rechazados: 0 };
  private casos = new Map<string, { total: number; ejemplos: Ejemplo[] }>();
  /** SIF -> instante (ms) a partir del que puede volver a enviar. */
  private siguiente = new Map<string, number>();
  /** factura -> primer rechazo aún sin subsanar. */
  private pendientes = new Map<string, Ejemplo>();
  /** NumSerieFactura de peticiones que fallaron por un fallo inyectado (http / soap-fault) y aún no se reenviaron. */
  private trasFallo = new Map<string, Ejemplo>();
  private reenvios = { total: 0, conIncidencia: 0 };
  private nvf = Informe.nvfVacio();
  /** RefRequerimiento -> cerrado (FinRequerimiento=S) desde el último reset. */
  private refs = new Map<string, boolean>();

  private static nvfVacio() {
    return { peticiones: 0, registros: 0, correctos: 0, aceptadosConErrores: 0, rechazados: 0, firmas: { validas: 0, noValidas: 0, ausentes: 0 }, enviosTrasCierre: 0 };
  }

  reset(): void {
    this.totales = { peticiones: 0, registros: 0, correctos: 0, aceptadosConErrores: 0, rechazados: 0 };
    this.casos.clear(); this.siguiente.clear(); this.pendientes.clear(); this.trasFallo.clear();
    this.reenvios = { total: 0, conIncidencia: 0 };
    this.nvf = Informe.nvfVacio(); this.refs.clear();
  }

  /** Petición a RequerimientoSOAP rechazada entera por el simulador. */
  requerimientoRechazado(codigo: number, momento: Date, detalle: string): void {
    this.nvf.peticiones++;
    this.anotar('nvfEnvioRechazado', { momento: momento.toISOString(), detalle: `Codigo[${codigo}] ${detalle}`.trim().slice(0, 300) });
  }

  /** Envío aceptado por RequerimientoSOAP. No cuenta para el control de flujo ni para los totales VERI*FACTU. */
  requerimiento(e: EnvioRequerimiento): void {
    const momento = e.momento.toISOString(), n = this.nvf;
    n.peticiones++;
    if (this.refs.has(e.ref) || this.refs.size < MAX_PENDIENTES) this.refs.set(e.ref, (this.refs.get(e.ref) ?? false) || e.fin);
    if (e.trasCierre) { n.enviosTrasCierre++; this.anotar('nvfTrasCierre', { momento, detalle: `RefRequerimiento ${e.ref}` }); }
    for (const l of e.lineas) {
      n.registros++;
      if (l.estado === 'Correcto') n.correctos++; else if (l.estado === 'AceptadoConErrores') n.aceptadosConErrores++; else n.rechazados++;
      if (this.trasFallo.delete(l.NumSerieFactura)) this.reenvios.total++;
      const ej = { momento, NumSerieFactura: l.NumSerieFactura, detalle: `${l.tipo} ${l.estado}${l.codigo ? ` (${l.codigo})` : ''} · RefRequerimiento ${e.ref}` };
      if (l.firma === 'valida') n.firmas.validas++;
      else {
        if (l.firma === 'ausente') n.firmas.ausentes++; else n.firmas.noValidas++;
        this.anotar('nvfFirma', { ...ej, detalle: `${ej.detalle} · ${l.notaFirma}`.slice(0, 500) });
      }
      if (e.forzado || l.codigo === undefined) continue;
      if (l.codigo === 2000) this.anotar('nvfHuella', ej);
      else if (CADENA.has(l.codigo)) this.anotar('nvfCadena', ej);
      else if (l.admitido) this.anotar('nvfAdmisibles', ej);
      else if (l.estado === 'Incorrecto') this.anotar('nvfRechazos', ej);
    }
  }

  private anotar(id: string, ejemplo: Ejemplo): void {
    const c = this.casos.get(id) ?? { total: 0, ejemplos: [] };
    c.total++;
    if (c.ejemplos.length < MAX_EJEMPLOS) c.ejemplos.push(ejemplo);
    this.casos.set(id, c);
  }

  /** Petición SOAP rechazada entera por el simulador (no por un fallo inyectado). */
  envioRechazado(codigo: number, momento: Date, detalle: string): void {
    this.totales.peticiones++;
    this.anotar('envioRechazado', { momento: momento.toISOString(), detalle: `Codigo[${codigo}] ${detalle}`.trim().slice(0, 300) });
  }

  /** Fallo inyectado que deja la petición sin procesar: sus registros deberían reenviarse. */
  falloInyectado(tipo: string, numeros: string[], momento: Date, requerimiento = false): void {
    if (requerimiento) this.nvf.peticiones++; else this.totales.peticiones++;
    for (const n of numeros) {
      if (this.trasFallo.size < MAX_PENDIENTES) this.trasFallo.set(n, { momento: momento.toISOString(), NumSerieFactura: n, detalle: `Fallo inyectado: ${tipo}` });
    }
  }

  envio(e: EnvioInforme): void {
    const momento = e.momento.toISOString(), t = e.momento.getTime();
    this.totales.peticiones++;
    const limite = this.siguiente.get(e.sif);
    if (limite !== undefined && t < limite && e.lineas.length < 1000) {
      this.anotar('controlFlujo', { momento, NumSerieFactura: e.lineas[0]?.NumSerieFactura, detalle: `${Math.ceil((limite - t) / 1000)} s antes de lo permitido, con ${e.lineas.length} registros` });
    }
    if (this.siguiente.has(e.sif) || this.siguiente.size < MAX_PENDIENTES) this.siguiente.set(e.sif, t + e.tiempoEspera * 1000);

    for (const l of e.lineas) {
      this.totales.registros++;
      if (l.estado === 'Correcto') this.totales.correctos++;
      else if (l.estado === 'AceptadoConErrores') this.totales.aceptadosConErrores++;
      else this.totales.rechazados++;

      if (this.trasFallo.delete(l.NumSerieFactura)) {
        this.reenvios.total++;
        if (e.incidencia) this.reenvios.conIncidencia++;
      }
      const ej = { momento, NumSerieFactura: l.NumSerieFactura, detalle: `${l.tipo} ${l.estado}${l.codigo ? ` (${l.codigo})` : ''}` };
      if (l.estado === 'Incorrecto' && l.codigo !== 3000 && !e.forzado) {
        if (!this.pendientes.has(l.factura) && this.pendientes.size < MAX_PENDIENTES) this.pendientes.set(l.factura, ej);
      } else if (l.estado !== 'Incorrecto' && l.tipo === 'Alta') {
        this.pendientes.delete(l.factura);
      }
      // Los códigos forzados con /_sim/faults no son culpa del SIF.
      if (e.forzado || l.codigo === undefined) continue;
      if (l.codigo === 2000) this.anotar('huella', ej);
      else if (CADENA.has(l.codigo)) this.anotar('cadena', ej);
      else if (l.codigo === 2005 || l.codigo === 2006) this.anotar('importes', ej);
      else if (l.codigo === 3000 && l.tipo === 'Alta') this.anotar('duplicados', ej);
      else if (l.codigo === 3002) this.anotar('anulacionesInexistentes', ej);
      else if (l.estado === 'Incorrecto' && l.codigo !== 3000) this.anotar('rechazos', ej);
    }
  }

  generar() {
    const comprobaciones: Comprobacion[] = COMPROBACIONES.map(([id, titulo, nivel, explicacion]) => {
      const c = id === 'sinSubsanar'
        ? { total: this.pendientes.size, ejemplos: [...this.pendientes.values()].slice(0, MAX_EJEMPLOS) }
        : this.casos.get(id) ?? { total: 0, ejemplos: [] };
      return { id, titulo, nivel: c.total ? nivel : 'ok', total: c.total, ejemplos: c.ejemplos, explicacion };
    });
    const sinReenviar = this.trasFallo.size;
    comprobaciones.push({
      id: 'reenviosTrasFallo', titulo: 'Reenvíos tras un fallo inyectado (HTTP o SOAP Fault)', nivel: sinReenviar ? 'aviso' : 'ok',
      total: this.reenvios.total, ejemplos: [...this.trasFallo.values()].slice(0, MAX_EJEMPLOS),
      explicacion: `${this.reenvios.total} registros reenviados tras el fallo, ${this.reenvios.conIncidencia} con Incidencia=S; ${sinReenviar} aún sin reenviar (los ejemplos). Informativo: cuándo marcar Incidencia=S depende del SIF.`,
    });
    const sinCerrar = [...this.refs].filter(([, cerrado]) => !cerrado).map(([ref]) => ref);
    if (this.nvf.peticiones) {
      for (const [id, titulo, nivel, explicacion] of COMPROBACIONES_NVF) {
        const c = id === 'nvfSinCerrar'
          ? { total: sinCerrar.length, ejemplos: sinCerrar.slice(0, MAX_EJEMPLOS).map((ref) => ({ momento: '', detalle: `RefRequerimiento ${ref}` })) }
          : this.casos.get(id) ?? { total: 0, ejemplos: [] };
        comprobaciones.push({ id, titulo, nivel: c.total ? nivel : 'ok', total: c.total, ejemplos: c.ejemplos, explicacion });
      }
    }
    const resultado = comprobaciones.some((c) => c.nivel === 'fallo') ? 'no apto' : 'apto';
    const { firmas, enviosTrasCierre, ...totalesNvf } = this.nvf;
    const noVerifactu = {
      requerimientos: { recibidos: this.refs.size, cerrados: this.refs.size - sinCerrar.length },
      totales: totalesNvf, firmas, enviosTrasCierre,
    };
    return { resultado, totales: { ...this.totales }, comprobaciones, noVerifactu };
  }

  html(): string {
    const inf = this.generar();
    const e = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const icono: Record<Nivel, string> = { ok: '✅', aviso: '⚠️', fallo: '❌' };
    const filas = inf.comprobaciones.map((c) => `<tr><td>${icono[c.nivel]}</td><td><b>${e(c.titulo)}</b><br><small>${e(c.explicacion)}</small>`
      + (c.ejemplos.length ? `<ul>${c.ejemplos.map((x) => `<li><code>${e(x.momento)}</code> ${e(x.NumSerieFactura)} ${e(x.detalle)}</li>`).join('')}</ul>` : '')
      + `</td><td>${c.total}</td></tr>`).join('');
    const t = inf.totales, n = inf.noVerifactu;
    return '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Informe de conformidad · verifactu-simulador</title>'
      + '<style>body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}td{vertical-align:top;padding:.5rem;border-top:1px solid #ddd}small{color:#555}</style></head><body>'
      + `<h1>Informe de conformidad: ${inf.resultado === 'apto' ? '✅ apto' : '❌ no apto'}</h1>`
      + `<p>${t.peticiones} peticiones · ${t.registros} registros: ${t.correctos} correctos, ${t.aceptadosConErrores} aceptados con errores, ${t.rechazados} rechazados.</p>`
      + (n.totales.peticiones ? `<p>NO VERI*FACTU: ${n.requerimientos.recibidos} requerimientos (${n.requerimientos.cerrados} cerrados) · ${n.totales.peticiones} peticiones · ${n.totales.registros} registros · `
        + `firmas: ${n.firmas.validas} válidas, ${n.firmas.noValidas} no válidas, ${n.firmas.ausentes} ausentes · ${n.enviosTrasCierre} envíos tras el cierre.</p>` : '')
      + `<table><tr><th></th><th>Comprobación</th><th>Casos</th></tr>${filas}</table>`
      + '<p><small>Desde el último reset. Lo genera el simulador a partir de lo que ha recibido; no es una certificación de la AEAT.</small></p></body></html>';
  }
}
