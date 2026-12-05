// Firmas XAdES-EPES de prueba como pide la especificación de firma v0.1.5, con una clave RSA desechable generada en cada
// ejecución (nunca se guarda ninguna clave privada en el repositorio).
import { createHash, generateKeyPairSync, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { SignedXml } from 'xml-crypto';

// --- Certificado X.509 autofirmado mínimo (DER a mano: node:crypto no crea certificados) ---
const largo = (n: number) => {
  if (n < 128) return Buffer.from([n]);
  const b: number[] = [];
  for (; n; n >>= 8) b.unshift(n & 255);
  return Buffer.from([0x80 | b.length, ...b]);
};
const tlv = (tag: number, ...c: Buffer[]) => { const v = Buffer.concat(c); return Buffer.concat([Buffer.from([tag]), largo(v.length), v]); };
const seq = (...c: Buffer[]) => tlv(0x30, ...c);
const oid = (s: string) => {
  const p = s.split('.').map(Number), out = [40 * p[0] + p[1]];
  for (const x of p.slice(2)) { const b = [x & 127]; for (let y = x >> 7; y; y >>= 7) b.unshift((y & 127) | 128); out.push(...b); }
  return tlv(6, Buffer.from(out));
};
const fecha = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
const nombre = (cn: string, serial: string) =>
  seq(tlv(0x31, seq(oid('2.5.4.5'), tlv(0x13, Buffer.from(serial)))), tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))));

export interface Certificado { clave: KeyObject; cert: X509Certificate }

/** Certificado de prueba con el NIF en serialNumber, como los de la FNMT (IDCES-NIF). */
export function certificado(o: { nif?: string; desde?: string; hasta?: string; bits?: number } = {}): Certificado {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: o.bits ?? 2048 });
  const alg = seq(oid('1.2.840.113549.1.1.11'), tlv(5));
  const nif = o.nif ?? '89890001K';
  const tbs = seq(tlv(0xa0, tlv(2, Buffer.from([2]))), tlv(2, Buffer.from([1, 2, 3])), alg, nombre('AC DE PRUEBA', 'X'),
    seq(fecha(new Date(o.desde ?? '2024-01-01')), fecha(new Date(o.hasta ?? '2035-01-01'))),
    nombre(`PRUEBA - ${nif}`, `IDCES-${nif}`), publicKey.export({ type: 'spki', format: 'der' }));
  return { clave: privateKey, cert: new X509Certificate(seq(tbs, alg, tlv(3, Buffer.from([0]), sign('sha256', tbs, privateKey)))) };
}

let firmas = 0;
const POLITICA = '<xades:SignaturePolicyIdentifier><xades:SignaturePolicyId><xades:SigPolicyId><xades:Identifier>urn:oid:2.16.724.1.3.1.1.2.1.9</xades:Identifier></xades:SigPolicyId>'
  + '<xades:SigPolicyHash><ds:DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"/><ds:DigestValue>G7roucf600+f03r/o0bAOQ6WAs0=</ds:DigestValue></xades:SigPolicyHash>'
  + '<xades:SigPolicyQualifiers><xades:SigPolicyQualifier><xades:SPURI>https://sede.administracion.gob.es/politica_de_firma_anexo_1.pdf</xades:SPURI></xades:SigPolicyQualifier></xades:SigPolicyQualifiers>'
  + '</xades:SignaturePolicyId></xades:SignaturePolicyIdentifier>';

/**
 * Firma XAdES enveloped del nodo raíz (RegistroAlta, RegistroAnulacion o RegistroEvento). La raíz debe declarar su xmlns.
 * dentro: elemento donde va ds:Signature (Evento para los eventos). sinPolitica: firma XAdES-BES (sin EPES).
 */
export function firmar(xml: string, c: Certificado, o: { dentro?: string; sinPolitica?: boolean; firmadoEn?: string } = {}): string {
  const id = `Signature-prueba-${++firmas}`; // xs:ID: único en todo el sobre
  const digest = createHash('sha256').update(c.cert.raw).digest('base64');
  const props = `<xades:QualifyingProperties xmlns:xades="http://uri.etsi.org/01903/v1.3.2#" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" Target="#${id}">`
    + `<xades:SignedProperties Id="${id}-signedprops"><xades:SignedSignatureProperties><xades:SigningTime>${o.firmadoEn ?? '2026-12-01T10:00:01+01:00'}</xades:SigningTime>`
    + '<xades:SigningCertificate><xades:Cert><xades:CertDigest><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>'
    + `<ds:DigestValue>${digest}</ds:DigestValue></xades:CertDigest><xades:IssuerSerial><ds:X509IssuerName>CN=AC DE PRUEBA</ds:X509IssuerName>`
    + '<ds:X509SerialNumber>66051</ds:X509SerialNumber></xades:IssuerSerial></xades:Cert></xades:SigningCertificate>'
    + `${o.sinPolitica ? '' : POLITICA}</xades:SignedSignatureProperties></xades:SignedProperties></xades:QualifyingProperties>`;
  const s = new SignedXml({
    privateKey: c.clave.export({ type: 'pkcs8', format: 'pem' }), publicCert: c.cert.toString(), objects: [{ content: props }],
    signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', canonicalizationAlgorithm: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
  });
  s.addReference({ xpath: '/*', uri: '', isEmptyUri: true, transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature'], digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256' });
  s.addReference({
    xpath: `//*[@Id='${id}-signedprops']`, type: 'http://uri.etsi.org/01903#SignedProperties',
    transforms: ['http://www.w3.org/TR/2001/REC-xml-c14n-20010315'], digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
  });
  s.computeSignature(xml, { prefix: 'ds', attrs: { Id: id }, location: { reference: o.dentro ? `//*[local-name(.)='${o.dentro}']` : '/*', action: 'append' } });
  return s.getSignedXml();
}
