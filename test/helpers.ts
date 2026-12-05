// Constructores de sobres SOAP con la misma forma que los ejemplos del manual del servicio web (prefijos sum/sum1).
import { camposAlta, camposAnulacion, camposEvento, huella } from '../src/hash.js';

export const NIF = '89890001K';
const NS_SUM = 'https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/SuministroLR.xsd';
export const NS_SUM1 = 'https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/SuministroInformacion.xsd';
const NS_CON = 'https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/ConsultaLR.xsd';

export interface Anterior { num: string; fecha: string; huella: string }

const SISTEMA = `<sum1:SistemaInformatico><sum1:NombreRazon>Proveedor SIF</sum1:NombreRazon><sum1:NIF>${NIF}</sum1:NIF>`
  + '<sum1:NombreSistemaInformatico>SIF de prueba</sum1:NombreSistemaInformatico><sum1:IdSistemaInformatico>77</sum1:IdSistemaInformatico>'
  + '<sum1:Version>1.0</sum1:Version><sum1:NumeroInstalacion>1</sum1:NumeroInstalacion><sum1:TipoUsoPosibleSoloVerifactu>S</sum1:TipoUsoPosibleSoloVerifactu>'
  + '<sum1:TipoUsoPosibleMultiOT>N</sum1:TipoUsoPosibleMultiOT><sum1:IndicadorMultiplesOT>N</sum1:IndicadorMultiplesOT></sum1:SistemaInformatico>';

const encadenamiento = (a?: Anterior) => a
  ? `<sum1:Encadenamiento><sum1:RegistroAnterior><sum1:IDEmisorFactura>${NIF}</sum1:IDEmisorFactura><sum1:NumSerieFactura>${a.num}</sum1:NumSerieFactura><sum1:FechaExpedicionFactura>${a.fecha}</sum1:FechaExpedicionFactura><sum1:Huella>${a.huella}</sum1:Huella></sum1:RegistroAnterior></sum1:Encadenamiento>`
  : '<sum1:Encadenamiento><sum1:PrimerRegistro>S</sum1:PrimerRegistro></sum1:Encadenamiento>';

export interface OpcionesAlta {
  num: string; fecha?: string; anterior?: Anterior; ts?: string; huella?: string;
  tipo?: string; cuota?: string; importe?: string; subsanacion?: string; rechazoPrevio?: string; emisor?: string;
}

/** RegistroAlta F1 (100 + 21 % IVA) con su huella calculada salvo que se fuerce otra. */
export function alta(o: OpcionesAlta): { xml: string; huella: string } {
  const fecha = o.fecha ?? '01-12-2026', ts = o.ts ?? '2026-12-01T10:00:00+01:00';
  const cuota = o.cuota ?? '21.00', importe = o.importe ?? '121.00', tipo = o.tipo ?? 'F1', emisor = o.emisor ?? NIF;
  const h = o.huella ?? huella(camposAlta({
    IDEmisorFactura: emisor, NumSerieFactura: o.num, FechaExpedicionFactura: fecha, TipoFactura: tipo,
    CuotaTotal: cuota, ImporteTotal: importe, HuellaAnterior: o.anterior?.huella, FechaHoraHusoGenRegistro: ts,
  }));
  const xml = '<sum1:RegistroAlta><sum1:IDVersion>1.0</sum1:IDVersion>'
    + `<sum1:IDFactura><sum1:IDEmisorFactura>${emisor}</sum1:IDEmisorFactura><sum1:NumSerieFactura>${o.num}</sum1:NumSerieFactura><sum1:FechaExpedicionFactura>${fecha}</sum1:FechaExpedicionFactura></sum1:IDFactura>`
    + '<sum1:NombreRazonEmisor>Empresa de prueba SL</sum1:NombreRazonEmisor>'
    + (o.subsanacion ? `<sum1:Subsanacion>${o.subsanacion}</sum1:Subsanacion>` : '')
    + (o.rechazoPrevio ? `<sum1:RechazoPrevio>${o.rechazoPrevio}</sum1:RechazoPrevio>` : '')
    + `<sum1:TipoFactura>${tipo}</sum1:TipoFactura><sum1:DescripcionOperacion>Servicios</sum1:DescripcionOperacion>`
    + (tipo === 'F2' || tipo === 'R5' ? '' : '<sum1:Destinatarios><sum1:IDDestinatario><sum1:NombreRazon>Cliente SA</sum1:NombreRazon><sum1:NIF>B00000034</sum1:NIF></sum1:IDDestinatario></sum1:Destinatarios>')
    + '<sum1:Desglose><sum1:DetalleDesglose><sum1:ClaveRegimen>01</sum1:ClaveRegimen><sum1:CalificacionOperacion>S1</sum1:CalificacionOperacion>'
    + '<sum1:TipoImpositivo>21</sum1:TipoImpositivo><sum1:BaseImponibleOimporteNoSujeto>100.00</sum1:BaseImponibleOimporteNoSujeto><sum1:CuotaRepercutida>21.00</sum1:CuotaRepercutida></sum1:DetalleDesglose></sum1:Desglose>'
    + `<sum1:CuotaTotal>${cuota}</sum1:CuotaTotal><sum1:ImporteTotal>${importe}</sum1:ImporteTotal>`
    + encadenamiento(o.anterior) + SISTEMA
    + `<sum1:FechaHoraHusoGenRegistro>${ts}</sum1:FechaHoraHusoGenRegistro><sum1:TipoHuella>01</sum1:TipoHuella><sum1:Huella>${h}</sum1:Huella></sum1:RegistroAlta>`;
  return { xml, huella: h };
}

export function anulacion(o: { num: string; fecha?: string; anterior?: Anterior; ts?: string; sinRegistroPrevio?: boolean }): { xml: string; huella: string } {
  const fecha = o.fecha ?? '01-12-2026', ts = o.ts ?? '2026-12-01T11:00:00+01:00';
  const h = huella(camposAnulacion({
    IDEmisorFacturaAnulada: NIF, NumSerieFacturaAnulada: o.num, FechaExpedicionFacturaAnulada: fecha,
    HuellaAnterior: o.anterior?.huella, FechaHoraHusoGenRegistro: ts,
  }));
  const xml = '<sum1:RegistroAnulacion><sum1:IDVersion>1.0</sum1:IDVersion>'
    + `<sum1:IDFactura><sum1:IDEmisorFacturaAnulada>${NIF}</sum1:IDEmisorFacturaAnulada><sum1:NumSerieFacturaAnulada>${o.num}</sum1:NumSerieFacturaAnulada><sum1:FechaExpedicionFacturaAnulada>${fecha}</sum1:FechaExpedicionFacturaAnulada></sum1:IDFactura>`
    + (o.sinRegistroPrevio ? '<sum1:SinRegistroPrevio>S</sum1:SinRegistroPrevio>' : '')
    + encadenamiento(o.anterior) + SISTEMA
    + `<sum1:FechaHoraHusoGenRegistro>${ts}</sum1:FechaHoraHusoGenRegistro><sum1:TipoHuella>01</sum1:TipoHuella><sum1:Huella>${h}</sum1:Huella></sum1:RegistroAnulacion>`;
  return { xml, huella: h };
}

const sobre = (cuerpo: string) => `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sum="${NS_SUM}" xmlns:sum1="${NS_SUM1}"><soapenv:Header/><soapenv:Body>${cuerpo}</soapenv:Body></soapenv:Envelope>`;

export function regFactu(registros: string[], nif = NIF, extraCabecera = ''): string {
  return sobre('<sum:RegFactuSistemaFacturacion><sum:Cabecera><sum1:ObligadoEmision><sum1:NombreRazon>Empresa de prueba SL</sum1:NombreRazon>'
    + `<sum1:NIF>${nif}</sum1:NIF></sum1:ObligadoEmision>${extraCabecera}</sum:Cabecera>`
    + registros.map((r) => `<sum:RegistroFactura>${r}</sum:RegistroFactura>`).join('')
    + '</sum:RegFactuSistemaFacturacion>');
}

/** Envío a RequerimientoSOAP (SWeb, anexo III): RemisionRequerimiento en la Cabecera. */
export function requerimiento(registros: string[], o: { ref?: string; fin?: boolean } = {}): string {
  return regFactu(registros, NIF, `<sum1:RemisionRequerimiento><sum1:RefRequerimiento>${o.ref ?? 'REQ1'}</sum1:RefRequerimiento>`
    + `${o.fin ? '<sum1:FinRequerimiento>S</sum1:FinRequerimiento>' : ''}</sum1:RemisionRequerimiento>`);
}

/** El registro con su xmlns en la raíz: así se firma suelto (especificación de firma §5) y se mete luego en el sobre. */
export const suelto = (registro: string) => registro.replace(/^<sum1:(RegistroAlta|RegistroAnulacion)>/, `<sum1:$1 xmlns:sum1="${NS_SUM1}">`);

const NS_EV = 'https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/EventosSIF.xsd';

/** RegistroEvento (EventosSIF.xsd) sin firmar, con su HuellaEvento calculada salvo que se fuerce otra. */
export function evento(o: { tipo: string; fecha: string; anterior?: { tipo: string; fecha: string; huella: string }; huella?: string }): { xml: string; huella: string } {
  const h = o.huella ?? huella(camposEvento({
    NIFProductor: NIF, IdSistemaInformatico: '77', Version: '1.0', NumeroInstalacion: '1', NIFObligado: NIF,
    TipoEvento: o.tipo, HuellaEventoAnterior: o.anterior?.huella, FechaHoraHusoGenEvento: o.fecha,
  }));
  const enc = o.anterior
    ? `<ev:EventoAnterior><ev:TipoEvento>${o.anterior.tipo}</ev:TipoEvento><ev:FechaHoraHusoGenEvento>${o.anterior.fecha}</ev:FechaHoraHusoGenEvento><ev:HuellaEvento>${o.anterior.huella}</ev:HuellaEvento></ev:EventoAnterior>`
    : '<ev:PrimerEvento>S</ev:PrimerEvento>';
  const xml = `<ev:RegistroEvento xmlns:ev="${NS_EV}"><ev:IDVersion>1.0</ev:IDVersion><ev:Evento>`
    + `<ev:SistemaInformatico><ev:NombreRazon>Proveedor SIF</ev:NombreRazon><ev:NIF>${NIF}</ev:NIF><ev:IdSistemaInformatico>77</ev:IdSistemaInformatico>`
    + '<ev:Version>1.0</ev:Version><ev:NumeroInstalacion>1</ev:NumeroInstalacion></ev:SistemaInformatico>'
    + `<ev:ObligadoEmision><ev:NombreRazon>Empresa de prueba SL</ev:NombreRazon><ev:NIF>${NIF}</ev:NIF></ev:ObligadoEmision>`
    + `<ev:FechaHoraHusoGenEvento>${o.fecha}</ev:FechaHoraHusoGenEvento><ev:TipoEvento>${o.tipo}</ev:TipoEvento>`
    + `<ev:Encadenamiento>${enc}</ev:Encadenamiento><ev:TipoHuella>01</ev:TipoHuella><ev:HuellaEvento>${h}</ev:HuellaEvento></ev:Evento></ev:RegistroEvento>`;
  return { xml, huella: h };
}

export function consulta(ejercicio: string, periodo: string, extra = ''): string {
  return sobre(`<con:ConsultaFactuSistemaFacturacion xmlns:con="${NS_CON}"><con:Cabecera><sum1:IDVersion>1.0</sum1:IDVersion>`
    + `<sum1:ObligadoEmision><sum1:NombreRazon>Empresa de prueba SL</sum1:NombreRazon><sum1:NIF>${NIF}</sum1:NIF></sum1:ObligadoEmision></con:Cabecera>`
    + `<con:FiltroConsulta><con:PeriodoImputacion><sum1:Ejercicio>${ejercicio}</sum1:Ejercicio><sum1:Periodo>${periodo}</sum1:Periodo></con:PeriodoImputacion>${extra}</con:FiltroConsulta>`
    + '<con:DatosAdicionalesRespuesta><con:MostrarNombreRazonEmisor>S</con:MostrarNombreRazonEmisor><con:MostrarSistemaInformatico>S</con:MostrarSistemaInformatico></con:DatosAdicionalesRespuesta>'
    + '</con:ConsultaFactuSistemaFacturacion>');
}
