// Módulos que genera scripts/build-probador.mjs al empaquetar.
declare module 'virtual:archivos' {
  /** Nombre del fichero de schemas/ → contenido (errores.properties ya decodificado de latin1). */
  const archivos: Record<string, string>;
  export default archivos;
}
declare module 'virtual:ejemplos' {
  /** Nombre del fichero de examples/ → contenido. */
  const ejemplos: Record<string, string>;
  export default ejemplos;
}
