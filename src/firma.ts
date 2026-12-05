// Comprobación de la firma XAdES-EPES de registros de facturación y de evento, según «Especificaciones técnicas para
// generación de la firma electrónica de los registros de facturación», AEAT v0.1.5 (06/03/2025).
// La AEAT no publica cómo valida la firma ni ningún código de error para ella: el resultado es un diagnóstico del
// simulador, nunca un código AEAT. Sin cadena de confianza, revocación ni apoderamientos.
import { createHash, X509Certificate } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';

const DS = 'http://www.w3.org/2000/09/xmldsig#';
const XADES = 'http://uri.etsi.org/01903/v1.3.2#';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
/** §4: RSA con SHA-256 (preferiblemente RSA/SHA256 o RSA/SHA512). */
const ALGORITMOS = new Set(['http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512']);
/** §4: política de firma de la AGE. */
const POLITICA = { oid: '2.16.724.1.3.1.1.2.1.9', digest: 'G7roucf600+f03r/o0bAOQ6WAs0=' };
const HASH: Record<string, string> = {
  'http://www.w3.org/2000/09/xmldsig#sha1': 'sha1',
  'http://www.w3.org/2001/04/xmlenc#sha256': 'sha256',
  'http://www.w3.org/2001/04/xmlenc#sha512': 'sha512',
};

export interface DiagnosticoFirma {
  estado: 'valida' | 'no valida' | 'ausente';
  /** Lo que hace la firma no válida. */
  problemas: string[];
  /** Lo que no invalida la firma pero conviene revisar (p. ej. certificado de un posible apoderado). */
  avisos: string[];
}

/** El certificado de prueba más habitual (FNMT) lleva el NIF en serialNumber; el de representante, en organizationIdentifier. */
const nifEnCertificado = (cert: X509Certificate, nif: string) => cert.subject.toUpperCase().includes(nif.toUpperCase());

const hijos = (el: Element, ns: string, nombre: string) =>
  Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).namespaceURI === ns && (n as Element).localName === nombre);
const texto = (el: Element | undefined, ns: string, nombre: string) =>
  el ? (el.getElementsByTagNameNS(ns, nombre)[0]?.textContent ?? '').trim() : '';

/**
 * Verifica la firma de un registro (documento cuya raíz es RegistroAlta, RegistroAnulacion o RegistroEvento).
 * nifs: NIF del obligado (y del emisor) que debería aparecer en el certificado. fecha: fecha y hora del registro.
 */
export function verificarFirma(xml: string, o: { nifs: string[]; fecha?: string }): DiagnosticoFirma {
  const problemas: string[] = [], avisos: string[] = [];
  let doc: Document;
  try {
    doc = new DOMParser({ errorHandler: { error: (m: string) => { throw new Error(m); }, fatalError: (m: string) => { throw new Error(m); } } })
      .parseFromString(xml, 'text/xml');
  } catch (e) {
    return { estado: 'no valida', problemas: [`No se pudo leer el registro firmado: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`], avisos };
  }
  const raiz = doc.documentElement;
  const firmas = Array.from(doc.getElementsByTagNameNS(DS, 'Signature'));
  if (!raiz || !firmas.length) return { estado: 'ausente', problemas: ['Falta ds:Signature (obligatoria fuera de VERI*FACTU: Orden HAC/1177/2024, art. 14).'], avisos };
  const firma = firmas[0];
  if (firmas.length > 1) problemas.push(`Hay ${firmas.length} ds:Signature; se comprueba la primera.`);

  // §5 y §6: firma del nodo RegistroAlta / RegistroAnulacion / RegistroEvento, guardada dentro de él (en Evento para los eventos).
  const padre = firma.parentNode as Element | null;
  if (padre !== raiz && !(padre?.localName === 'Evento' && padre.parentNode === raiz)) {
    problemas.push(`ds:Signature no está donde dice la especificación (${raiz.localName}/Signature o RegistroEvento/Evento/Signature).`);
  }
  const signedInfo = hijos(firma, DS, 'SignedInfo')[0];
  const refs = signedInfo ? hijos(signedInfo, DS, 'Reference') : [];
  const transformaciones = (r: Element) => Array.from(r.getElementsByTagNameNS(DS, 'Transform')).map((t) => t.getAttribute('Algorithm'));
  if (!refs.some((r) => r.getAttribute('URI') === '' && transformaciones(r).includes(ENVELOPED))) {
    problemas.push(`Ninguna Reference con URI="" y transformación enveloped-signature: la firma no cubre el nodo ${raiz.localName} completo.`);
  }
  const algoritmo = signedInfo?.getElementsByTagNameNS(DS, 'SignatureMethod')[0]?.getAttribute('Algorithm') ?? '';
  if (!ALGORITMOS.has(algoritmo)) problemas.push(`SignatureMethod ${algoritmo || '(ninguno)'}: la especificación pide RSA con SHA-256 o SHA-512.`);

  // Integridad: digest de cada Reference y SignatureValue, con el certificado de KeyInfo.
  try {
    const v = new SignedXml({ getCertFromKeyInfo: SignedXml.getCertFromKeyInfo });
    v.loadSignature(firma);
    if (!v.checkSignature(xml)) problemas.push('El DigestValue de alguna Reference no coincide: el registro o sus propiedades firmadas cambiaron después de firmar.');
  } catch (e) {
    problemas.push(`Firma criptográfica no válida: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
  }

  let cert: X509Certificate | undefined;
  try {
    const b64 = texto(firma, DS, 'X509Certificate').replace(/\s+/g, '');
    cert = new X509Certificate(Buffer.from(b64, 'base64'));
  } catch {
    problemas.push('KeyInfo no trae un X509Certificate legible.');
  }
  if (cert) {
    const clave = cert.publicKey;
    if (clave.asymmetricKeyType !== 'rsa' || (clave.asymmetricKeyDetails?.modulusLength ?? 0) < 1024) problemas.push('La clave del certificado debe ser RSA de 1024 bits o más (§4).');
    // §3: certificado en vigor «en la fecha del registro de facturación o evento».
    const desde = Date.parse(cert.validFrom), hasta = Date.parse(cert.validTo);
    for (const [que, f] of [['la fecha del registro', o.fecha], ['SigningTime', texto(firma, XADES, 'SigningTime')]] as const) {
      const t = f ? Date.parse(f) : NaN;
      if (!Number.isNaN(t) && (t < desde || t > hasta)) problemas.push(`El certificado no estaba en vigor en ${que} (${f}); válido de ${cert.validFrom} a ${cert.validTo}.`);
    }
    const nifs = [...new Set(o.nifs.filter(Boolean))];
    if (nifs.length && !nifs.some((n) => nifEnCertificado(cert!, n))) {
      avisos.push(`El certificado (${cert.subject.replace(/\n/g, ', ')}) no lleva el NIF ${nifs.join(' ni ')}: solo vale si es de un representante, apoderado o colaborador social (no se comprueba).`);
    }
  }

  // XAdES-EPES (§4): SignedProperties firmadas, certificado firmante y política de la AGE.
  const props = firma.getElementsByTagNameNS(XADES, 'SignedProperties')[0];
  if (!props) {
    problemas.push('Falta xades:SignedProperties: la firma no es XAdES.');
  } else {
    const id = props.getAttribute('Id');
    if (!id || !refs.some((r) => r.getAttribute('URI') === `#${id}` && r.getAttribute('Type') === 'http://uri.etsi.org/01903#SignedProperties')) {
      problemas.push('Ninguna Reference de tipo SignedProperties apunta a xades:SignedProperties.');
    }
    if (!texto(props, XADES, 'SigningTime')) problemas.push('Falta xades:SigningTime.');
    const certs = Array.from(props.getElementsByTagNameNS(XADES, 'CertDigest'));
    const coincide = cert && certs.some((c) => {
      const alg = HASH[c.getElementsByTagNameNS(DS, 'DigestMethod')[0]?.getAttribute('Algorithm') ?? ''];
      return alg && createHash(alg).update(cert.raw).digest('base64') === texto(c, DS, 'DigestValue');
    });
    if (!certs.length) problemas.push('Falta xades:SigningCertificate.');
    else if (cert && !coincide) problemas.push('Ningún CertDigest de xades:SigningCertificate corresponde al certificado de KeyInfo.');
    const politica = props.getElementsByTagNameNS(XADES, 'SignaturePolicyId')[0];
    const oid = texto(politica, XADES, 'Identifier').replace(/^urn:oid:/, '');
    if (!politica) problemas.push('Falta xades:SignaturePolicyIdentifier: la firma es XAdES-BES, no EPES.');
    else if (oid !== POLITICA.oid || texto(politica.getElementsByTagNameNS(XADES, 'SigPolicyHash')[0], DS, 'DigestValue') !== POLITICA.digest) {
      problemas.push(`La política de firma no es la de la AGE (urn:oid:${POLITICA.oid}, DigestValue ${POLITICA.digest}).`);
    }
  }
  return { estado: problemas.length ? 'no valida' : 'valida', problemas, avisos };
}

/** Texto para la respuesta o el informe: «[simulador] Firma …». Vacío si la firma es válida y no hay avisos. */
export function resumenFirma(d: DiagnosticoFirma): string {
  if (d.estado === 'ausente') return `[simulador] Firma ausente. ${d.problemas[0]}`;
  const partes = [...d.problemas, ...d.avisos.map((a) => `Aviso: ${a}`)];
  if (!partes.length) return '';
  return `[simulador] Firma ${d.estado === 'valida' ? 'válida' : 'no válida'}: ${partes.join(' ')}`;
}
