# verifactu-simulador

**Web del proyecto:** https://marcosvil01.github.io/verifactu-simulador/ (qué hace, cómo se usa y sus límites, de un vistazo). Para probarlo sin instalar nada, el **probador**: https://marcosvil01.github.io/verifactu-simulador/probador/ (el simulador corre en tu navegador; la firma XAdES solo se detecta, no se verifica).

[![Web del simulador: envío de un registro de alta y respuesta del simulador](site/share.jpg)](https://marcosvil01.github.io/verifactu-simulador/)

Simulador local del servicio web VERI\*FACTU de la AEAT. Sirve para probar de principio a fin un sistema informático de facturación (SIF) sin certificado y sin llamar a la AEAT real.

No es un producto de la AEAT ni está avalado por ella. Reproduce lo que dicen sus documentos publicados (ver [Fuentes](#fuentes)). Donde la AEAT no documenta el comportamiento, el simulador hace una suposición y aquí se indica cuál.

## Qué hace

- **SOAP 1.1 por HTTP**, sin certificado, en la misma ruta que el puerto `SistemaVerifactu` del WSDL oficial:
  `POST /wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP`
  - `RegFactuSistemaFacturacion`: altas y anulaciones (hasta 1000 `RegistroFactura` por envío, el límite del XSD).
  - `ConsultaFactuSistemaFacturacion`: consulta de los registros guardados.
- **Validación XSD** de cada petición con los esquemas oficiales, como dice *Validaciones y errores* §3.1:
  - Si un **valor** de un registro no cumple el XSD (por ejemplo `ImporteTotal=121.001`), solo ese registro sale `Incorrecto` con `1100` «Valor o tipo incorrecto del campo: ImporteTotal»; el resto se procesa.
  - Si el error es **estructural** (falta o sobra un elemento), está en la `Cabecera` o hay más de 1000 registros, se rechaza el envío entero con SOAP Fault `Codigo[4102]`.
  - XML mal formado o con `<!DOCTYPE`: `4103`. Cuerpo vacío: `4138`.
- **Validaciones de negocio por registro**, con los códigos y textos de `errores.properties`:

  | Comprobación | Código | Resultado |
  |---|---|---|
  | Huella (SHA-256) que no coincide con la recalculada | 2000 | AceptadoConErrores |
  | `ImporteTotal` / `CuotaTotal` que no cuadran con el desglose (margen de 10 €) | 2005 / 2006 | AceptadoConErrores |
  | `PrimerRegistro=S` habiendo ya registros **aceptados** de ese SIF y NIF (la cadena es **simulada**, ver abajo) | 2007 | AceptadoConErrores |
  | Huella del registro anterior: longitud / formato (64 hex en mayúsculas) | 2002 / 2003 | AceptadoConErrores |
  | Huella anterior igual a la propia | 2008 | AceptadoConErrores |
  | `RegistroAnterior` distinto del último registro recibido de ese SIF (**simulado**, ver abajo) | 2003 | AceptadoConErrores |
  | `IDEmisorFactura` distinto del NIF de `ObligadoEmision` | 1108 | Incorrecto |
  | `NumSerieFactura` con caracteres no permitidos | 1130 | Incorrecto |
  | Fecha de expedición inexistente / futura / anterior al 28-10-2024 | 1105 / 1112 / 1152 | Incorrecto |
  | `TipoRectificativa`, `FacturasRectificadas`, `FacturasSustituidas`, `ImporteRectificacion` incoherentes con `TipoFactura` | 1114–1119 | Incorrecto |
  | `Destinatarios` obligatorio (F1, F3, R1–R4) o prohibido (F2, R5) | 1189 / 1190 | Incorrecto |
  | `RechazoPrevio` sin `Subsanacion=S` | 1153 / 1161 | Incorrecto |
  | `FacturaSimplificadaArt7273=S` fuera de F1, F3, R1–R4; `FacturaSinIdentifDestinatarioArt61d=S` fuera de F2, R5 | 1183 / 1185 | Incorrecto |
  | `Macrodato=S` con `ImporteTotal` < 100.000.000; o sin `Macrodato=S` a partir de esa cifra | 1138 / 1139 | Incorrecto |
  | `Tercero` sin `EmitidaPorTerceroODestinatario`, o con valor `D`; `T` sin `Tercero`; `D` sin `Destinatarios`; NIF del tercero igual al emisor | 1155 / 1159 / 1186 / 1158 / 1188 | Incorrecto |
  | F2 cuya suma de base + cuota supera 3.000 € (+10 €), salvo acuerdo de facturación o art. 61d | 1150 | Incorrecto |
  | Alta de un registro que ya existe | 3000 (+ `RegistroDuplicado`) | Incorrecto |
  | Anulación «sin registro previo» de uno que existe (**código simulado**: el anexo 6.2 dice ERROR(10) sin código) | 3000 | Incorrecto |
  | Subsanación o anulación de un registro que no existe (**código simulado**: el anexo dice ERROR(3) / ERROR(6) sin código) | 3002 | Incorrecto |
  | `RemisionRequerimiento` en el endpoint VERI\*FACTU | 4126 | SOAP Fault |

  La combinación `Subsanacion` / `RechazoPrevio` / `SinRegistroPrevio` sigue el anexo 6 («Operativas de alta y anulación admisibles») de *Validaciones y errores*.
- **Respuesta** `RespuestaRegFactuSistemaFacturacion` con `CSV` (solo si se acepta algún registro), `DatosPresentacion`, `Cabecera`, `TiempoEsperaEnvio`, `EstadoEnvio` (Correcto / ParcialmenteCorrecto / Incorrecto) y una `RespuestaLinea` por registro. En `test/soap.test.ts` cada respuesta 200 se valida contra `RespuestaSuministro.xsd` o `RespuestaConsultaLR.xsd`, igual que las de los tests de extremo a extremo. Las respuestas de error (SOAP Fault, HTTP) no se validan contra XSD.
- **Cotejo de QR**: `GET /wlpl/TIKE-CONT/ValidarQR?nif=…&numserie=…&fecha=DD-MM-AAAA&importe=…` (añade `&formato=json` para respuesta JSON). Responde «Encontrada» / «No encontrada» y los errores de parámetros 1001–1004 y 2001–2006 de la especificación del QR.
- **Modo NO VERI\*FACTU**: respuesta a requerimientos (`RequerimientoSOAP`), validación de un registro suelto (`ValRegistroNoVF`), cotejo de QR «No contrastable», comprobación de la firma XAdES de los registros y del registro de eventos. Ver [Modo NO VERI\*FACTU](#modo-no-verifactu).
- **Inyección de fallos y administración** bajo `/_sim/` (no existe en la AEAT).
- **Informe de conformidad** (`/_sim/report`): con lo que ha recibido, dice si tu SIF respeta el control de flujo, calcula bien la huella y la cadena, subsana sus rechazos y reenvía tras un fallo. Resultado «apto» / «no apto». Ver [Informe de conformidad](#informe-de-conformidad).
- **Censo simulado** (opcional): una lista NIF + nombre que hace de censo de la AEAT, para probar los rechazos por NIF no identificado.
- **Reloj simulado**: fija o adelanta la hora del simulador para probar fechas y plazos de forma reproducible.

## Cómo arrancarlo

Requiere Node 20 o superior y pnpm.

```sh
pnpm install
pnpm start                                   # compila y escucha en http://127.0.0.1:8080
node dist/cli.js --port 8080 --data datos.json --wait 60
```

| Opción | Por defecto | Qué hace |
|---|---|---|
| `--port` | 8080 | Puerto HTTP |
| `--host` | 127.0.0.1 | Interfaz. Pon `0.0.0.0` solo si el SIF corre en otra máquina o contenedor |
| `--data` | (en memoria) | Guarda el estado en ese JSON y lo recupera al arrancar |
| `--wait` | 60 | Valor de `TiempoEsperaEnvio` en las respuestas |
| `--censo` | (sin censo) | JSON `[{"nif": "…", "nombre": "…"}]`: activa el censo simulado |
| `--now` | (hora real) | Arranca con el reloj en esa fecha ISO-8601; sigue corriendo |

Con Docker, sin instalar Node:

```sh
docker build -t verifactu-simulador .
docker run --rm -p 127.0.0.1:8080:8080 verifactu-simulador            # admite las mismas opciones: --wait 0 --censo ...
```

Dentro del contenedor escucha en `0.0.0.0`, así que la comprobación de `Host` contra DNS rebinding no se aplica: publica el puerto **solo en 127.0.0.1** como en el ejemplo. Para `--censo` o `--data`, monta el fichero con `-v`.

## Cómo apuntar tu SIF al simulador

Cambia la URL del servicio de pruebas de la AEAT (`https://prewww1.aeat.es/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP`) por:

```
http://127.0.0.1:8080/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP
```

Es HTTP sin TLS ni certificado de cliente: desactiva en tu SIF la carga del certificado para este entorno. La URL del QR equivalente es `http://127.0.0.1:8080/wlpl/TIKE-CONT/ValidarQR`.

Prueba rápida con los ejemplos incluidos:

```sh
curl -X POST -H "Content-Type: text/xml; charset=UTF-8" \
  --data-binary @examples/alta-primer-registro.xml \
  http://127.0.0.1:8080/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP
```

`examples/` tiene una cadena completa: `alta-primer-registro.xml`, `alta-encadenada.xml`, `anulacion.xml` y `consulta.xml`.

## Administración e inyección de fallos

| Método y ruta | Qué hace |
|---|---|
| `GET /_sim/records` | Lista los registros guardados |
| `POST /_sim/reset` | Borra registros, cadenas y fallos pendientes |
| `GET /_sim/faults` | Fallos pendientes |
| `POST /_sim/faults` | Añade un fallo (JSON, ver abajo) |
| `DELETE /_sim/faults` | Borra los fallos pendientes |
| `GET /_sim/report` | Informe de conformidad en JSON (`?formato=html` para verlo en el navegador) |
| `GET` / `POST` / `DELETE /_sim/clock` | Hora del simulador. `{"now": "2026-12-01T10:00:00+01:00"}` la pone y el reloj sigue corriendo; con `"fijo": true` se congela. `{"offsetMs": 86400000}` la adelanta. `DELETE` vuelve a la real |
| `GET` / `PUT` / `DELETE /_sim/censo` | Censo simulado (lista `[{"nif", "nombre"}]`, como mucho 10000; cada NIF debe tener bien la letra o dígito de control) |
| `GET` / `POST` / `DELETE /_sim/requerimientos` | Referencias de requerimiento que «existen en la AEAT» (ver [Modo NO VERI\*FACTU](#modo-no-verifactu)). `POST {"ref": "REQ1"}` da una de alta; `GET` lista cada una con recuentos y `GET ?ref=REQ1` da su detalle, con los registros recibidos; `DELETE` las borra todas y `DELETE ?ref=REQ1`, una |
| `POST /_sim/eventos/verificar` | Comprueba un lote exportado de registros de evento (cuerpo XML) |

`reset` borra registros, cadenas, fallos, el informe y lo recibido en cada requerimiento, pero no el censo, el reloj ni las referencias de requerimiento: son configuración.

Los `POST` y `PUT` a `/_sim/` exigen `Content-Type: application/json` (si no, 415); `/_sim/eventos/verificar`, `application/xml` o `text/xml`. Cada fallo se aplica a las `count` peticiones siguientes a `VerifactuSOAP` o `RequerimientoSOAP` (por defecto 1), en orden de llegada. Los de `type: "error"` solo los consume `RegFactuSistemaFacturacion`: una consulta no los gasta.

```sh
# Los 3 próximos envíos responden con el código 1100 en cada línea
curl -X POST localhost:8080/_sim/faults -H "Content-Type: application/json" -d '{"type":"error","code":1100,"count":3}'
# Otros tipos
-d '{"type":"soap-fault","faultstring":"Servicio no disponible"}'
-d '{"type":"http","status":503}'
-d '{"type":"delay","ms":30000}'     # retardo; úsalo para provocar el timeout de tu cliente
```

Con `type: "error"` el efecto depende del grupo del código en `errores.properties`: los de «rechazo del envío completo» (41xx, 35xx…) devuelven SOAP Fault; los de «rechazo de la factura» (1xxx, 3xxx) marcan cada línea `Incorrecto` y no se guarda nada; los de «aceptación» (2xxx) marcan las líneas `AceptadoConErrores` y sí se guardan.

## Informe de conformidad

`GET /_sim/report` resume lo que el simulador ha visto desde el último `reset`. Cada comprobación sale `ok`, `aviso` o `fallo`, con el número de casos y hasta 5 ejemplos. Si hay algún `fallo`, el resultado es «no apto».

| Comprobación | Si hay casos | Qué mira |
|---|---|---|
| Control de flujo | fallo | Un envío del mismo SIF y obligado antes de que pase el `TiempoEsperaEnvio` de la respuesta anterior, con menos de 1000 registros (Orden HAC/1177/2024, art. 16.2) |
| Huella incorrecta (2000) | fallo | La huella no coincide con la recalculada |
| Encadenamiento (2002, 2003, 2007, 2008) | fallo | `RegistroAnterior` mal formado o que no es el último recibido, igual al propio, o `PrimerRegistro` repetido |
| Envíos rechazados enteros | fallo | XML mal formado, fuera del XSD, vacío o con la cabecera rechazada (41xx) |
| Importes (2005, 2006) | aviso | `ImporteTotal` o `CuotaTotal` no cuadran con el desglose |
| Registros rechazados | aviso | Rechazos de negocio (1xxx) |
| Rechazos sin subsanar | aviso | Rechazos que después no se aceptaron con otra alta o una subsanación |
| Altas duplicadas (3000) | aviso | El SIF reenvió una factura ya registrada sin consultar antes |
| Anulaciones o subsanaciones de inexistentes (3002) | aviso | |
| Reenvíos tras un fallo inyectado | aviso si queda alguno | Tras un `http` o `soap-fault` inyectado, si los registros se reenviaron y cuántos con `Incidencia=S`. Es informativo: cuándo marcar la incidencia depende de cuánto tarde el SIF |

Si el SIF ha enviado algo a `RequerimientoSOAP`, el informe añade las comprobaciones NO VERI\*FACTU (ver [más abajo](#informe-no-verifactu)). El JSON lleva además `noVerifactu`: requerimientos recibidos y cerrados, totales de esos envíos, firmas (`validas`, `noValidas`, `ausentes`) y envíos tras el cierre. Los campos de siempre (`resultado`, `totales`, `comprobaciones`) no cambian; `totales` solo cuenta lo enviado a `VerifactuSOAP`.

Los códigos inyectados con `/_sim/faults` (`type: "error"`) no cuentan como culpa del SIF. El seguimiento de reenvíos usa solo `NumSerieFactura`. El control de flujo se mide con el reloj del simulador. Si tus tests usan una hora simulada en el SIF, ponla también aquí antes de cada envío (`POST /_sim/clock` con `now`). Con `"fijo": true` el tiempo no avanza: adelántalo entre envíos o el control de flujo dará fallo.

Úsalo al final de tus tests de extremo a extremo: `expect((await fetch(url + '/_sim/report').then(r => r.json())).resultado).toBe('apto')`.

## Modo NO VERI\*FACTU

Un SIF «NO VERI\*FACTU» no envía nada a la AEAT: guarda sus registros firmados y los remite solo cuando la AEAT se los pide con un requerimiento (Orden HAC/1177/2024, art. 18). El simulador reproduce los servicios que la AEAT publica para ese caso y comprueba la firma y los eventos, que la AEAT no comprueba en línea.

| Método y ruta | Qué hace |
|---|---|
| `POST /wlpl/TIKE-CONT/ws/SistemaFacturacion/RequerimientoSOAP` | Remisión bajo requerimiento (puerto `sfRequerimiento` del WSDL): mismo XSD y misma respuesta que `VerifactuSOAP`, sin consulta |
| `POST /wlpl/TIKE-CONT/ws/SistemaFacturacion/ValRegistroNoVF` | Valida un `RegistroAlta` o `RegistroAnulacion` sin guardarlo |
| `GET /wlpl/TIKE-CONT/ValidarQRNoVerifactu?nif=…&numserie=…&fecha=…&importe=…` | Cotejo de QR de una factura NO VERI\*FACTU |
| `GET` / `POST` / `DELETE /_sim/requerimientos` | Requerimientos que «existen en la AEAT» (**simulado**) |
| `POST /_sim/eventos/verificar` | Comprueba un lote exportado de registros de evento (**simulado**: la AEAT no recibe eventos) |

```sh
# 1. La AEAT «envía» el requerimiento: da de alta su referencia
curl -X POST localhost:8080/_sim/requerimientos -H "Content-Type: application/json" -d '{"ref":"REQ2026001"}'
# 2. El SIF remite los registros (examples/requerimiento.xml lleva RefRequerimiento y FinRequerimiento=S)
curl -X POST -H "Content-Type: text/xml; charset=UTF-8" --data-binary @examples/requerimiento.xml \
  http://127.0.0.1:8080/wlpl/TIKE-CONT/ws/SistemaFacturacion/RequerimientoSOAP
# 3. Validar un registro suelto (examples/registro-noverifactu.xml es el ejemplo sin firmar de la AEAT)
curl -X POST -H "Content-Type: text/xml; charset=UTF-8" --data-binary @examples/registro-noverifactu.xml \
  http://127.0.0.1:8080/wlpl/TIKE-CONT/ws/SistemaFacturacion/ValRegistroNoVF
# 4. Cotejo del QR: siempre «No contrastable»
curl "http://127.0.0.1:8080/wlpl/TIKE-CONT/ValidarQRNoVerifactu?nif=89890001K&numserie=12345678-G33&fecha=01-09-2024&importe=241.4&formato=json"
# 5. Comprobar los eventos exportados por el SIF
curl -X POST localhost:8080/_sim/eventos/verificar -H "Content-Type: application/xml" --data-binary @eventos.xml
```

`examples/requerimiento.xml` no lleva firma, así que su línea sale `Correcto` con la descripción `[simulador] Firma ausente…`.

### RequerimientoSOAP

- **Cabecera** (*Validaciones y errores* §3.1.1, punto 5; rechazo del envío entero con SOAP Fault, §4.1):

  | Caso | Código |
  |---|---|
  | Sin `RemisionRequerimiento`, o con `RefRequerimiento` vacía (**simulado**) | 4125 |
  | `RefRequerimiento` con algo que no sea letras o cifras | 4133 |
  | `RefRequerimiento` que no está dada de alta en `/_sim/requerimientos` («deberá existir en la AEAT») | 4122 (**relación simulada**) |
  | `RemisionVoluntaria` en un requerimiento | 4127 |
  | `RemisionRequerimiento` en `VerifactuSOAP` | 4126 |

  Con censo simulado, además, los mismos 4104 / 4116 / 4117 / 4123 / 4124 que en VERI\*FACTU.
- **Almacén aparte.** La AEAT gestiona los dos servicios en sistemas distintos, «sin compartición de los registros de facturación remitidos entre ellos» (SWeb §6.6). Lo recibido por requerimiento no sale en `/_sim/records`, en `ConsultaFactu` ni en `ValidarQR`, y no choca con los registros VERI\*FACTU. Se ve en `GET /_sim/requerimientos?ref=…`, que guarda como mucho 10000 registros por requerimiento: del resto solo cuenta cuántos llegan (`noGuardados`).
- **Cada registro es nuevo**: «se darán de alta como un registro nuevo en la AEAT, independientemente de si son registros de alta o anulación» (SWeb §10). No hay 3000 (duplicado) ni 3002 (anulación o subsanación de un registro inexistente).
- **Errores admisibles.** «Todos los errores provocados por validaciones de negocio se marcarán como errores admisibles […] con la única excepción de las validaciones asociadas a la identificación de `<NIF>` o `<IdOtro>`» (*Validaciones y errores* §4.3.2). Un 1112 (fecha futura) sale `AceptadoConErrores` con su código; un 1108 o un 1193 sigue `Incorrecto`. Un valor fuera del XSD sigue siendo `Incorrecto` 1100: no es una validación de negocio. La huella (2000) y el encadenamiento (2002, 2003, 2007, 2008) se comprueban igual que en VERI\*FACTU, pero con la cadena de cada requerimiento.
- **Varios envíos por requerimiento.** El último lleva `FinRequerimiento=S` (SWeb, anexo III), que cierra el requerimiento.
- **Respuesta**: la de `VerifactuSOAP` (`RespuestaSuministro.xsd`): `CSV` si se acepta algún registro (Orden, arts. 16.5 y 18), `EstadoEnvio`, `TiempoEsperaEnvio` con el valor de `--wait` y una `RespuestaLinea` por registro.

### Firma de los registros

La firma es obligatoria fuera de VERI\*FACTU (Orden HAC/1177/2024, art. 14). En cada `RegistroAlta` y `RegistroAnulacion` recibido por `RequerimientoSOAP` el simulador comprueba, según las *Especificaciones técnicas para generación de la firma electrónica* v0.1.5:

- que `ds:Signature` está en `RegistroAlta/Signature` o `RegistroAnulacion/Signature` y firma el nodo completo: una `Reference URI=""` con la transformación `enveloped-signature` (§5 y §6);
- el digest de cada `Reference` y el `SignatureValue`, con el certificado de `KeyInfo` (con [xml-crypto](https://github.com/node-saml/xml-crypto));
- RSA con SHA-256 o SHA-512 y clave de 1024 bits o más (§4);
- XAdES-EPES: `SignedProperties` firmadas, `SigningTime`, un `SigningCertificate` que corresponde al certificado y la política de firma de la AGE, `urn:oid:2.16.724.1.3.1.1.2.1.9` con `DigestValue` `G7roucf600+f03r/o0bAOQ6WAs0=` (§4);
- que el certificado estaba en vigor en la fecha del registro (`FechaHoraHusoGenRegistro`) y en `SigningTime` (§3);
- que el sujeto del certificado lleva el NIF del obligado o del emisor. Si no lo lleva es solo un aviso: puede ser de un representante, apoderado o colaborador social.

La firma se comprueba sobre el registro como documento propio, tal como se firmó (§5). Si el sobre declara el prefijo del registro (`sum1`) y el registro no, se le añade esa declaración antes de verificar. Los comentarios del sobre no cuentan; si el texto localizado no tiene el `IDFactura` de la línea, la firma sale «no válida» con ese motivo.

El resultado va al final de `DescripcionErrorRegistro` como `[simulador] Firma ausente…` o `[simulador] Firma no válida: …`, **sin código y sin cambiar `EstadoRegistro`**, y cuenta en el informe. Con la firma válida y sin avisos no se añade nada.

### ValRegistroNoVF

El servicio de validación de registros «No VERI\*FACTU» (doc. 0.2): valida un solo `RegistroAlta` o `RegistroAnulacion` contra `SuministroInformacion.xsd` y las reglas de negocio, «sin guardar ningún tipo de información», y no valida la firma (§1 y §4.3). Responde con `RespuestaValRegistNoVeriFactu.xsd`:

- si el XML no cumple el esquema, `DescripcionErrorFormatoXML` con el formato del ejemplo del doc. (`Código[4102]. El XML no cumple el esquema…: detalle`);
- si lo cumple, `RespuestaValidacion` con `IDFactura`, `Operacion`, `RefExterna`, `EstadoRegistro` y, si hay error, `CodigoErrorRegistro` y `DescripcionErrorRegistro`.

### ValidarQRNoVerifactu

Mismos parámetros, errores 1001–1004 y 2001–2006, HTML y `formato=json` que `ValidarQR` (*Especificaciones del código QR* v0.5.0, §5.2 y §9.2.2). Con los parámetros bien, responde siempre «No contrastable» / `resultado` `02`: el JSON es el del ejemplo del documento, igual byte a byte al que devolvió la AEAT real (pruebas y producción) el 05-12-2026. La página HTML lleva el texto de la AEAT: la factura «ha sido expedida por un sistema informático de facturación que NO es VERI\*FACTU […] por lo que no se puede contrastar».

### Registro de eventos

`POST /_sim/eventos/verificar` recibe un `RegistroEvento` o un elemento cualquiera que contenga varios, en el orden en que se generaron, y devuelve un JSON con `resultado` («correcto» / «con problemas»), `problemas`, `avisos` y el número de firmas válidas, no válidas y ausentes. Comprueba:

- cada evento contra `EventosSIF.xsd`;
- la `HuellaEvento` con los campos de la especificación de huella v0.1.2, §3.c (`NIF` del productor, `ID`, `IdSistemaInformatico`, `Version`, `NumeroInstalacion`, `NIF` del obligado, `TipoEvento`, `HuellaEvento` anterior y `FechaHoraHusoGenEvento`), SHA-256 en hexadecimal en mayúsculas;
- la cadena por obligado y sistema (Orden, arts. 2.b y 9.3): que `EventoAnterior` coincide con el evento anterior del lote, que no hay un segundo `PrimerEvento=S` y que las fechas no van hacia atrás;
- la firma, igual que en los registros, en `RegistroEvento/Evento/Signature` (especificación de firma §6);
- el registro resumen (tipo 10) cada 6 horas de funcionamiento y antes de cerrar (Orden, art. 9.2).

### Informe NO VERI\*FACTU

| Comprobación | Si hay casos | Qué mira |
|---|---|---|
| Envíos rechazados enteros | fallo | XML mal formado, fuera del XSD o cabecera rechazada (4122, 4125, 4127, 4133…) |
| Huella incorrecta (2000) | fallo | Como en VERI\*FACTU |
| Encadenamiento (2002, 2003, 2007, 2008) | fallo | Dentro de cada requerimiento |
| Firma ausente o no válida | fallo | Ver [Firma de los registros](#firma-de-los-registros) |
| Registros rechazados (NIF o IDOtro) | aviso | Los únicos rechazos de negocio en un requerimiento, más los valores fuera del XSD (1100) |
| Errores de negocio admitidos | aviso | Errores que en VERI\*FACTU rechazarían el registro y aquí salen `AceptadoConErrores` |
| Envíos después de `FinRequerimiento=S` | aviso | Se aceptan y se anotan aquí |
| Requerimientos sin `FinRequerimiento=S` | aviso | Requerimientos con envíos y aún sin cerrar |

## Uso en GitHub Actions

El repositorio es también una acción: arranca el simulador en segundo plano dentro de tu job, solo en `127.0.0.1`, y la subacción `report` exige «apto» al final.

```yaml
jobs:
  verifactu:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - id: sim
        uses: marcosvil01/verifactu-simulador@v1
        with:
          wait: 0                       # TiempoEsperaEnvio; 0 para que los tests no esperen
          # port: 8080                  # 0 = uno libre
          # censo: tests/censo.json     # ruta relativa a tu repositorio
          # now: 2026-12-01T10:00:00+01:00
      - name: Tests del SIF contra el simulador
        env:
          VERIFACTU_URL: ${{ steps.sim.outputs.soap-url }}
        run: npm test                   # tu SIF lee la URL del servicio de VERIFACTU_URL
      - uses: marcosvil01/verifactu-simulador/report@v1
        if: ${{ !cancelled() }}
```

| Entrada | Por defecto | Qué hace |
|---|---|---|
| `port` | 8080 | Puerto en 127.0.0.1 (0 = uno libre) |
| `wait` | 60 | `TiempoEsperaEnvio` en las respuestas |
| `censo` | (sin censo) | JSON del censo simulado |
| `now` | (hora real) | Fecha ISO-8601 con la que arranca el reloj |
| `node-version` | (la del runner) | Node que se instala; vacío usa el del runner si es 20 o superior y, si no, instala Node 24 |

Salidas: `url` (`http://127.0.0.1:PUERTO`, para `/_sim/*`) y `soap-url` (el servicio VERI*FACTU). La acción compila el simulador con su `pnpm-lock.yaml` (pnpm vía `npx`, sin instalarlo aparte), espera hasta 30 s a que responda y deja el log en `$RUNNER_TEMP/verifactu-simulador.log`.

`report` lee `/_sim/report`, escribe la tabla de comprobaciones en el log y en el resumen del job, y falla si el resultado no es «apto». Con `require-apto: false` solo informa; su salida `resultado` vale `apto` o `no apto`. Si no le pasas `url`, usa la del simulador arrancado en el mismo job.

La prueba de la propia acción (`.github/workflows/action-test.yml`) corre en `ubuntu-latest`. En Windows no está comprobado que el proceso en segundo plano siga vivo entre pasos.

## Seguridad y límites

Es una herramienta local de pruebas, sin autenticación.

- Escuchando en loopback (lo normal) solo acepta `Host` `127.0.0.1`, `localhost` o `[::1]` (con puerto): una web no puede usarlo con DNS rebinding. Si llega `Origin`, debe ser el propio servidor. Las dos comprobaciones devuelven 403.
- Cuerpos de más de 8 MB: 413 (1000 registros ocupan unos 3–4 MB), también en los servicios NO VERI\*FACTU y en `/_sim/eventos/verificar` (como mucho 10000 eventos por lote). Como mucho 4 validaciones XSD a la vez; el resto espera.
- No se admite `<!DOCTYPE` (4103, o 400 en `/_sim/eventos/verificar`): sin entidades externas ni expansión de entidades. La firma se lee después de esa comprobación.
- Con `--data`, el fichero se escribe de forma atómica (temporal y renombrado). Si al arrancar está truncado o no es del simulador, se avisa y no arranca.

## Qué se simula y qué no

- **Encadenamiento.** La AEAT solo documenta los avisos 2002, 2003, 2007 y 2008. El simulador además compara `RegistroAnterior` con el último registro **recibido** de la misma cadena (NIF obligado + NIF del productor + `IdSistemaInformatico` + `NumeroInstalacion`), también si fue rechazado, porque sigue en la cadena del SIF. Si no coincide, lo marca `AceptadoConErrores` con el código 2003 y añade a la descripción `[simulador] …` con el registro esperado. La AEAT no publica un código propio para este caso. Los reenvíos de un registro ya recibido (misma huella, entre las últimas 10000 de esa cadena) no cuentan como eslabón nuevo. El aviso 2007 sí es de la AEAT («ya existen registros de facturación para dicho SIF y NIF», §4.3.1), pero qué cuenta como «ese SIF» es la misma clave simulada; solo cuentan los registros aceptados, porque la AEAT no guarda los rechazados.
- **Huella.** Se recalcula con el algoritmo de la especificación; según su apartado 7, una huella incorrecta deja el registro «Aceptado con errores» (2000), no lo rechaza. Se aceptan las grafías equivalentes de importes (`123.1` = `123.10`). En la descripción del error se añade la huella esperada y la cadena usada, para depurar.
- **Registro con un valor inválido en `IDFactura`** (o en el `IDFactura` de una anulación): se rechaza el envío entero con Fault 4102, porque una línea `Incorrecto 1100` tendría que repetir ese valor y la respuesta dejaría de cumplir el XSD. No se sabe qué devuelve la AEAT en este caso.
- **Un solo código por línea.** Si un registro tiene varios errores, se devuelve el primero: primero los rechazos y luego los avisos. El orden exacto de prioridad de la AEAT no está publicado.
- **CSV**: 16 caracteres alfanuméricos aleatorios. No tiene el formato real ni se puede verificar.
- **Sin certificado de cliente.** No se comprueban el certificado TLS ni los apoderamientos (4108–4112, 2001…). En `VerifactuSOAP` tampoco la firma XAdES (`ds:Signature`), que VERI\*FACTU no exige (RD 1007/2023, art. 16.3).
- **Censo simulado.** Solo si lo configuras (`--censo` o `PUT /_sim/censo`); si no, cualquier NIF vale, como hasta ahora. Con censo:
  - Cabecera: `ObligadoEmision` con letra o dígito de control incorrecto → 4116; fuera del censo → 4104; con otro `NombreRazon` → 4104 (**código simulado**: la AEAT no publica uno para el nombre). `Representante`: 4117 / 4123 / 4124. Todos rechazan el envío entero.
  - Por registro: un `IDDestinatario` con NIF fuera del censo, con letra de control incorrecta o con otro nombre → 1193. NIF de `Tercero` → 1110 (**código simulado**: 1109 y 1110 tienen el mismo texto y la AEAT no dice a qué bloque va cada uno). Los `IDOtro` no se comprueban.
  - El nombre se compara sin mayúsculas, tildes ni espacios repetidos (supuesto: la AEAT no publica cómo compara).
  - Control de los NIF: letra del DNI, NIE (X/Y/Z) y K/L/M; en personas jurídicas, letra si empieza por N, P, Q, R, S o W, dígito si empieza por A, B, E o H, y cualquiera de los dos en el resto.
- **Control de flujo**: `TiempoEsperaEnvio` es fijo (`--wait`) y no se penaliza a quien envía antes de tiempo: se anota como fallo en el informe de conformidad.
- **Reloj**: con `/_sim/clock` o `--now`, las validaciones de fechas (1112, 1152…), `TimestampPresentacion` y el informe usan la hora simulada.
- **SOAP Fault**: HTTP 500 y `faultcode` `env:Client`, como manda SOAP 1.1. El formato `Codigo[NNNN].texto` copia el ejemplo del manual; el contenido exacto de `detail` de la AEAT no se reproduce.
- **Consulta**: filtra por `ObligadoEmision` (o `Destinatario`), `PeriodoImputacion` (año y mes de la **fecha de expedición**, supuesto) y `NumSerieFactura`. Ignora el resto de filtros. Nunca pagina (`IndicadorPaginacion=N`).
- **QR**: «Encontrada» solo si la factura existe, no está anulada y el importe coincide con `ImporteTotal` (supuesto, a partir del ejemplo 9.1.2.2). La respuesta HTML es mínima, no la página de la Sede.
- **Fuera de alcance**: no se validan tipos impositivos, claves de régimen, recargo de equivalencia, NIF-IVA ni `FechaFinVeriFactu`. Tampoco el aviso 2004 (`FechaHoraHusoGenRegistro` posterior a la hora de la AEAT): la AEAT no publica el margen que admite.

### NO VERI\*FACTU: lo simulado

- **Referencias de requerimiento.** El simulador no sabe qué requerimientos «existen en la AEAT»: valen las dadas de alta en `/_sim/requerimientos`. Que una referencia desconocida dé el 4122 («el valor del campo RefRequerimiento es incorrecto») es una deducción. `reset` no borra las referencias.
- **`RefRequerimiento` vacía.** El XSD la admite (`TextMax18Type` no tiene longitud mínima); se trata como ausente: 4125 («obligatorio»).
- **Tope de 10000 registros guardados por requerimiento** (propio del simulador, para que el fichero de `--data` no crezca sin límite). Los envíos siguientes se procesan y se cuentan igual.
- **Orden de los errores de cabecera** (4127, 4125, 4133, 4122 y luego el censo): no está publicado.
- **4129, 4130 y 4131 no se implementan.** El 4129 («FinRequerimiento es obligatorio») contradice el XSD (`minOccurs="0"`) y el diseño de registro («si no se informa […] valor N»). El 4131 («valor de FinRequerimiento incorrecto») no tiene caso: el XSD ya limita el campo a S/N y otro valor da 4102. El 4130 (`FinRequerimiento` en `VerifactuSOAP`) no se alcanza: va dentro de `RemisionRequerimiento`, que antes da 4126.
- **Envíos después de `FinRequerimiento=S`.** La AEAT no dice qué hace con ellos. Se aceptan y el informe los anota como aviso. Tampoco se cierra un requerimiento por plazo.
- **Qué errores son «de identificación de NIF o IdOtro».** La AEAT no publica la lista: se tratan así los códigos cuyo texto oficial en `errores.properties` menciona NIF o IDOtro. De los que comprueba el simulador: 1108, 1110, 1188 y 1193.
- **Encadenamiento en requerimientos.** Cada requerimiento lleva su propia cadena, con el mismo 2003 simulado de VERI\*FACTU (`RegistroAnterior` distinto del último recibido). El mismo registro enviado dos veces en un requerimiento, en el mismo envío o en dos, se acepta las dos veces (sin 3000 ni `RegistroDuplicado`); la AEAT no lo documenta.
- **Respuesta de RequerimientoSOAP.** La AEAT no publica ningún ejemplo. La `Cabecera` se devuelve como llega, con `RemisionRequerimiento` («Cabecera equivalente a la enviada», SWeb §6.4.4). `TiempoEsperaEnvio` es el de `--wait` y no se hace cumplir ni cuenta en el informe: no se sabe si la AEAT aplica el control de flujo a los requerimientos.
- **Firma.** La AEAT no publica cómo valida la firma ni ningún código para ella, y su servicio de validación no la comprueba. Por eso el resultado es un diagnóstico `[simulador]` sin código que no cambia `EstadoRegistro`, y en el informe una firma ausente o no válida es un fallo. No hay cadena de confianza (lista TSL de la UE), revocación (OCSP/CRL), certificado «cualificado» ni apoderamientos: se confía en el certificado de `KeyInfo`, así que la firma demuestra integridad, no autoría. De la política de la AGE solo se comparan el OID y su `DigestValue`.
- **ValRegistroNoVF.**
  - El documento no dice si la petición va en un sobre SOAP o suelta (sus ejemplos van sueltos): se aceptan las dos y se responde igual que llegó (**inferido**).
  - La ruta es `ValRegistroNoVF`, la del §1 del documento y la del cliente de pruebas de la AEAT (`opciones.js`); los §7.1 y §8 dicen `ValRegistroNoVerifactu`, de antes del cambio de URL de la revisión 0.1.
  - Se aplican las reglas de negocio de VERI\*FACTU (el doc. 0.2, §3, dice que un error de negocio rechaza el registro), menos las que necesitan registros previos (3000, 3002, encadenamiento con el registro anterior) y el 1108, porque no hay `Cabecera`. Con censo simulado se comprueban los destinatarios (1193).
  - Cualquier error de XSD, también el de un valor (que en `RegFactu` sería 1100), da `DescripcionErrorFormatoXML` con 4102.
- **ValidarQRNoVerifactu.**
  - Si hay varios errores se devuelven todos, como en `ValidarQR`. La AEAT real, con un NIF erróneo y sin importe, devolvió solo el 2001: no publica la prioridad.
  - El JSON va en UTF-8; la AEAT usa ISO-8859-15.
  - La página HTML es mínima.
- **Eventos.** La AEAT nunca recibe eventos, así que todo `/_sim/eventos/verificar` es propio del simulador:
  - No hay formato oficial de lote: vale cualquier raíz que contenga los `RegistroEvento`, en orden.
  - La AEAT no publica ningún ejemplo de huella de evento con el que contrastar el cálculo.
  - El tiempo de funcionamiento se deduce de las fechas de los eventos. Entre dos eventos seguidos el sistema se da por encendido, salvo después de un resumen (tipo 10), porque pudo apagarse: el tramo siguiente empieza en el próximo evento. Si un tramo pasa de 6 horas sin resumen, es un problema. Si el lote no termina en un resumen, es solo un aviso: la exportación puede hacerse con el sistema en marcha.

## Desarrollo

```sh
pnpm typecheck && pnpm test && pnpm build
```

Código en `src/`: `hash.ts` (huella), `soap.ts` (alta, anulación, consulta, requerimientos y `ValRegistroNoVF`), `firma.ts` (firma XAdES), `eventos.ts` (registro de eventos), `xml.ts` (XSD y XML), `qr.ts`, `server.ts`, `cli.ts`. Los tests de firma generan en cada ejecución una clave RSA y un certificado de prueba desechables: el repositorio no guarda ninguna clave privada. La huella y las reglas se han escrito desde la documentación de la AEAT, sin copiar código de ningún SIF, para que el simulador pueda encontrar errores del SIF en lugar de repetirlos.

## Fuentes

Documentos consultados y descargados el 04-12-2026 (los del modo NO VERI\*FACTU, el 05-12-2026); los SHA-256 son de los ficheros descargados esos días.

| Documento | Versión | URL | SHA-256 |
|---|---|---|---|
| WSDL `SistemaFacturacion.wsdl` | tikeV1.0 | https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tikeV1.0/cont/ws/SistemaFacturacion.wsdl | `05919120…af48602` |
| Descripción del servicio web VERI\*FACTU | 1.0.3 (28-07-2025) | https://sede.agenciatributaria.gob.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/Veri-Factu_Descripcion_SWeb.pdf | `b3570f6a…e553c02` |
| Especificaciones técnicas para la huella o hash | 0.1.2 (27-08-2024) | https://www.agenciatributaria.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/Veri-Factu_especificaciones_huella_hash_registros.pdf | `f4334c25…2653d7de` |
| Validaciones y errores | 1.2.2 (08-04-2026) | https://www.agenciatributaria.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/Validaciones_Errores_Veri-Factu.pdf | `426eb926…3513440` |
| Listado de códigos de error (`errores.properties`) | sin versión | https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tikeV1.0/cont/ws/errores.properties | `06519ceb…481d5902` |
| Especificaciones técnicas del código QR | 0.5.0 (10-12-2025) | https://www.agenciatributaria.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/DetalleEspecificacTecnCodigoQRfactura.pdf | `f86b3c26…1501b49eb` |
| Servicio de validación de registros no verificables «No VERI\*FACTU» | 0.2 (17-09-2025) | https://www.agenciatributaria.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/Descripcion_ServicioWeb_ValidacionNoVerifactu.pdf | `747a9ce4…3c662f22` |
| Especificaciones técnicas para generación de la firma electrónica de los registros de facturación | 0.1.5 (06-03-2025) | https://www.agenciatributaria.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/Espec-Tecnicas/EspecTecGenerFirmaElectRfact.pdf | `60953acd…c04af481` |
| Anexo con ejemplos de firma (`ejemploRegistro.xml`, `ejemploRegistro-firmado-epes-xades4j.xml`) | sin versión | https://www.agenciatributaria.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/Espec-Tecnicas/AnexosEjemplosFirmaRegFact.zip | `66fac533…c2c4b24e` |
| Preguntas frecuentes de desarrolladores | 1.3 (04-12-2025) | https://www.agenciatributaria.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/FAQs-Desarrolladores.pdf | `73906dc8…c09d5e` |
| Opciones del cliente web de pruebas (`opciones.js`: rutas de `RequerimientoSOAP` y `ValRegistroNoVF`) | sin versión | https://prewww2.aeat.es/static_files/common/internet/dep/aplicaciones/es/aeat/tikeV1.0/cont/ws/opciones.js | — |
| Orden HAC/1177/2024 (arts. 2, 9, 14, 16 y 18; anexo) | BOE-A-2024-22138, consolidada | https://www.boe.es/buscar/act.php?id=BOE-A-2024-22138 | — |
| Real Decreto 1007/2023 (arts. 8, 12 y 16) | BOE-A-2023-24840, consolidado | https://www.boe.es/buscar/act.php?id=BOE-A-2023-24840 | — |
| Cotejo QR NO VERI\*FACTU de la AEAT (respuesta real, sin certificado) | 05-12-2026 | https://prewww2.aeat.es/wlpl/TIKE-CONT/ValidarQRNoVerifactu y https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQRNoVerifactu | — |

### Esquemas en `schemas/`

Copias sin modificar de los XSD oficiales (cabeceras de la AEAT incluidas), comprobadas por SHA-256 contra la descarga del 04-12-2026 desde `https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tikeV1.0/cont/ws/`:

| Fichero | SHA-256 |
|---|---|
| `SuministroLR.xsd` | `26bacfc6229d1a314758753244219ba207b2dcc8e2a22f7ab60b8ab6bae877e1` |
| `SuministroInformacion.xsd` | `ee4c1655175644de44c4c25055ffeb8e5f4bb4bc3834ce8254d4222ef18c8aa1` |
| `RespuestaSuministro.xsd` | `82acf80f785643caac13087aae66808ed721a13f08ca5218cf8ae81b695549ef` |
| `ConsultaLR.xsd` | `bf2cdb8fc4b95b291757a72b76d8fffca06a6d30d9329122ca2fd6b2d5f8f1b1` |
| `RespuestaConsultaLR.xsd` | `de35063acb8d9ba0d6ae51acc6b595de9c2b12333250e95e13108ef5f2670d45` |
| `SistemaFacturacion.wsdl` | `05919120708ff7650612fa6683c9336eaf919335d9a4db10e86759190af48602` |
| `errores.properties` | `06519ceb23422bd6b0ad3bfb659e3007615050da4920781d12cff536481d5902` |
| `RespuestaValRegistNoVeriFactu.xsd` (05-12-2026; igual en `prewww2.aeat.es`) | `8f47af4f3c49d29b6a62aed261c09f171e855ad6d6bb72ef3fc0b147dc9572f0` |
| `EventosSIF.xsd` (05-12-2026; la copia de `prewww2.aeat.es` solo cambia un espacio en blanco) | `241ce3fa3f01dc81a4495692b92152c48c0760e46de31f06551225270133ae54` |

- `xmldsig-core-schema.xsd` es el esquema del W3C (https://www.w3.org/TR/xmldsig-core/xmldsig-core-schema.xsd) sin su `DOCTYPE` externo, para validar sin red.
- `SuministroInformacion.xsd` y `EventosSIF.xsd` importan xmldsig desde una URL remota; al cargarlos, el simulador cambia esa ruta por la copia local **solo en memoria**. Los ficheros en disco no se tocan.
- `examples/registro-noverifactu.xml` y `test/fixtures/ejemploRegistro-firmado-epes-xades4j.xml` son, sin modificar, los dos ficheros del anexo con ejemplos de firma de la AEAT (SHA-256 `328ff657…2fdcdc8d` y `1aa6d875…3f59666`; el primero viene con finales de línea CRLF y git lo guarda con LF, como los demás ficheros de texto).
- `sim-soap-envelope.xsd` es propio del simulador: un sobre SOAP 1.1 mínimo que valida el contenido del `Body` contra los XSD oficiales.

## Licencia

Código bajo [Apache-2.0](LICENSE). Los ficheros de `schemas/` (XSD, WSDL y `errores.properties`) y los dos ejemplos de firma de la AEAT son documentos publicados por la AEAT y se incluyen sin modificar, solo para validar; no están cubiertos por esa licencia.
