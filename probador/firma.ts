// Sustituto de src/firma.ts en el probador del navegador. La verificación de la firma XAdES necesita node:crypto
// (X509Certificate) y xml-crypto, que no van en el navegador: aquí solo se ve si la firma está o falta.
// Una firma presente cuenta como válida y su línea lo avisa; para verificarla, el simulador local.
import type { DiagnosticoFirma } from '../src/firma.js';

const DS = 'http://www.w3.org/2000/09/xmldsig#';
export const NO_COMPROBADA = 'Firma presente, no comprobada: el probador del navegador no verifica la firma XAdES. Compruébala con el simulador local (pnpm start o Docker).';

export function verificarFirma(xml: string, _o: { nifs: string[]; fecha?: string }): DiagnosticoFirma {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) return { estado: 'no valida', problemas: ['No se pudo leer el registro firmado.'], avisos: [] };
  if (!doc.getElementsByTagNameNS(DS, 'Signature').length) {
    return { estado: 'ausente', problemas: ['Falta ds:Signature (obligatoria fuera de VERI*FACTU: Orden HAC/1177/2024, art. 14).'], avisos: [] };
  }
  return { estado: 'valida', problemas: [], avisos: [NO_COMPROBADA] };
}

export function resumenFirma(d: DiagnosticoFirma): string {
  if (d.estado === 'ausente') return `[simulador] Firma ausente. ${d.problemas[0]}`;
  if (d.estado === 'no valida') return `[simulador] Firma no válida: ${d.problemas.join(' ')}`;
  return `[simulador] ${NO_COMPROBADA}`;
}
