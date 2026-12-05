# Guía de VERI\*FACTU y NO VERI\*FACTU

Qué exige la AEAT a un programa de facturación en cada modalidad, para qué sirve y cómo probarlo con el simulador.

## Qué es VERI\*FACTU

Desde la Ley 11/2021, de medidas de prevención y lucha contra el fraude fiscal, el programa con el que una empresa o un profesional factura (un **SIF**, sistema informático de facturación) tiene que garantizar la integridad, conservación, accesibilidad, legibilidad, trazabilidad e inalterabilidad de sus registros. Los requisitos están en el [Real Decreto 1007/2023](https://www.boe.es/buscar/act.php?id=BOE-A-2023-24840) y los detalles técnicos en la [Orden HAC/1177/2024](https://www.boe.es/buscar/act.php?id=BOE-A-2024-22138).

En la práctica, por cada factura el SIF genera un **registro de facturación** (de alta y, si la factura se anula, de anulación) con:

- los datos de la factura: emisor, número, fecha, tipo, desglose de IVA, importes;
- una **huella** SHA-256 del registro, que incluye la huella del registro anterior: los registros forman una **cadena** y no se puede cambiar uno sin que se note;
- los datos del propio SIF: productor, nombre, versión e instalación.

La factura lleva además un **código QR** con el NIF, el número, la fecha y el importe, que cualquiera puede cotejar en la sede de la AEAT.

La norma permite dos modalidades:

- **VERI\*FACTU** («sistemas de emisión de facturas verificables»): el SIF envía cada registro a la AEAT de forma automática, en el momento.
- **NO VERI\*FACTU**: el SIF no envía nada; conserva los registros firmados y lleva un registro de eventos. Solo los remite cuando la AEAT se los pide con un **requerimiento**.

Las fechas a partir de las que es obligatorio han cambiado varias veces (la última modificación del Real Decreto 1007/2023 se publicó en el BOE el 25-11-2026). Consulta las vigentes en la [web de la AEAT](https://sede.agenciatributaria.gob.es/Sede/iva/sistemas-informaticos-facturacion-verifactu.html), no en esta guía.

## Para qué sirve

- **Para la AEAT**: que una venta facturada no pueda borrarse ni cambiarse después sin dejar rastro (el software de «doble uso» queda prohibido).
- **Para quien recibe la factura**: en VERI\*FACTU puede escanear el QR y comprobar en la sede de la AEAT que la factura está registrada.
- **Para la empresa que usa VERI\*FACTU**: se presume que el sistema cumple «por diseño» parte de los requisitos (Orden, art. 3). No tiene que firmar los registros ni llevar registro de eventos.
- **Para el productor del SIF**: es quien responde de que el programa cumple, con una declaración responsable. Un fallo en la huella, la cadena o el envío es un fallo del producto.

## VERI\*FACTU en detalle

### Qué tiene que hacer el SIF

1. Generar el registro de alta o anulación de cada factura, con su huella encadenada a la anterior.
2. Enviarlo a la AEAT por el servicio web SOAP `VerifactuSOAP`, con certificado electrónico (Orden, art. 4.c: «envío automatizado de los registros de facturación»).
3. Respetar el **control de flujo** (Orden, art. 16.2): esperar el `TiempoEsperaEnvio` que devuelve cada respuesta (60 s al principio) o juntar hasta 1000 registros por envío.
4. Leer la respuesta: cada registro sale `Correcto`, `AceptadoConErrores` o `Incorrecto` (rechazado). Un rechazado se corrige y se vuelve a enviar como subsanación.
5. Si la AEAT no responde, guardar los registros y reenviarlos después marcados con `Incidencia=S`.
6. Imprimir el QR y la leyenda «VERI\*FACTU» o «Factura verificable en la sede electrónica de la AEAT», que solo pueden llevar las facturas de un sistema que remite todos sus registros.

### Qué hace el simulador

| Función | Cómo |
|---|---|
| Recibir altas, anulaciones y consultas | `POST /wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP`, sin certificado, en `127.0.0.1` |
| Validar como la AEAT | XSD oficiales, reglas de negocio y códigos de `errores.properties` |
| Comprobar huella y cadena | Recalcula la huella con código propio; si no coincide, `AceptadoConErrores` con 2000 |
| Responder | CSV, `EstadoEnvio`, `TiempoEsperaEnvio` y una línea por registro |
| Cotejar el QR | `GET /wlpl/TIKE-CONT/ValidarQR`: «Encontrada» o «No encontrada» |
| Provocar fallos | `/_sim/faults`: HTTP 503, SOAP Fault, retardo o un código de error |
| Fijar la hora y el censo | `/_sim/clock` y `/_sim/censo` |
| Decir si tu SIF es apto | `GET /_sim/report`: control de flujo, huella, cadena, rechazos sin subsanar, duplicados y reenvíos |

### Cómo integrarlo

1. Arranca el simulador: `pnpm start` (o Docker), en `http://127.0.0.1:8080`.
2. En tu SIF, cambia la URL de pruebas de la AEAT (`https://prewww1.aeat.es`) por `http://127.0.0.1:8080`. La ruta es la misma y no hace falta certificado.
3. Lanza tus pruebas: altas, anulaciones, subsanaciones, consultas.
4. Provoca los fallos que la AEAT real no te deja provocar y comprueba que tu SIF reintenta bien.
5. Al final, exige «apto»:

```sh
# Los 2 próximos envíos responden con HTTP 503
curl -X POST localhost:8080/_sim/faults -H "Content-Type: application/json" -d '{"type":"http","status":503,"count":2}'
# ¿Es apto?
curl localhost:8080/_sim/report
```

En GitHub Actions basta con `uses: marcosvil01/verifactu-simulador@v1` al principio del job y `marcosvil01/verifactu-simulador/report@v1` al final ([ejemplo completo](../docs/#uso-en-github-actions)).

## NO VERI\*FACTU en detalle

### Qué tiene que hacer el SIF

1. Generar los mismos registros de alta y anulación, con la misma huella y la misma cadena.
2. **Firmar cada registro** con firma electrónica XAdES-EPES y un certificado cualificado del obligado o de su representante (Orden, art. 14; *Especificaciones técnicas para generación de la firma electrónica*, v0.1.5).
3. Llevar un **registro de eventos**: arranque y parada del modo NO VERI\*FACTU, detección de anomalías, exportaciones, restauración de copias… Cada evento lleva su huella, va encadenado al anterior y va firmado. Por cada 6 horas de funcionamiento, y antes de apagarse, el SIF genera un evento resumen (Orden, art. 9.2).
4. Conservar registros y eventos. Los eventos nunca se envían a la AEAT: se consultan en el propio sistema o se exportan.
5. Cuando la AEAT lo pida, **remitir los registros** por el servicio `RequerimientoSOAP`, con la referencia del requerimiento (`RefRequerimiento`) en la cabecera y `FinRequerimiento=S` en el último envío (Orden, art. 18; *Descripción del servicio web*, anexo III).
6. Imprimir el QR sin leyenda. Al cotejarlo, la AEAT responde siempre «No contrastable»: no tiene la factura.

Un mismo programa puede funcionar en las dos modalidades (SIF «dual»). Mientras funciona como NO VERI\*FACTU tiene que llevar el registro de eventos (*Preguntas frecuentes de desarrolladores* 1.3, cap. 15).

### Qué hace el simulador

| Función | Cómo |
|---|---|
| Hacer de AEAT que requiere | `/_sim/requerimientos`: das de alta la referencia del requerimiento |
| Recibir la remisión | `POST …/SistemaFacturacion/RequerimientoSOAP`: cabecera (4122, 4125, 4126, 4127, 4133), XSD, huella y cadena por requerimiento |
| Aplicar la regla de errores admisibles | Los errores de negocio salen `AceptadoConErrores`, salvo los de identificación de NIF o IDOtro |
| Comprobar la firma | XAdES-EPES de cada registro: digest, firma, política de la AGE, certificado en vigor y NIF. Es un diagnóstico `[simulador]`: no cambia la respuesta |
| Validar un registro suelto | `POST …/SistemaFacturacion/ValRegistroNoVF`, sin guardarlo, como el servicio de la AEAT |
| Cotejar el QR | `GET /wlpl/TIKE-CONT/ValidarQRNoVerifactu`: «No contrastable», igual que la AEAT |
| Comprobar el registro de eventos | `POST /_sim/eventos/verificar`: XSD, huella, cadena, firma y resumen cada 6 horas |
| Decir si tu SIF es apto | `GET /_sim/report` añade firma, requerimientos sin cerrar y envíos tras el cierre |

### Cómo integrarlo

1. Arranca el simulador, igual que en VERI\*FACTU.
2. Da de alta el requerimiento que «envía» la AEAT.
3. Haz que tu SIF remita sus registros a `RequerimientoSOAP` con esa referencia y `FinRequerimiento=S` en el último envío.
4. Mira la descripción de cada línea: si la firma falta o no es válida, lo dice con el prefijo `[simulador]`.
5. Exporta el registro de eventos de tu SIF y compruébalo.
6. Exige «apto» en el informe.

```sh
curl -X POST localhost:8080/_sim/requerimientos -H "Content-Type: application/json" -d '{"ref":"REQ2026001"}'
curl -X POST -H "Content-Type: text/xml; charset=UTF-8" --data-binary @requerimiento.xml \
  http://127.0.0.1:8080/wlpl/TIKE-CONT/ws/SistemaFacturacion/RequerimientoSOAP
curl -X POST localhost:8080/_sim/eventos/verificar -H "Content-Type: application/xml" --data-binary @eventos.xml
curl localhost:8080/_sim/report
```

Todos los endpoints, códigos y casos simulados están en la [documentación](../docs/#modo-no-verifactu).

## Diferencias entre VERI\*FACTU y NO VERI\*FACTU

| | VERI\*FACTU | NO VERI\*FACTU |
|---|---|---|
| Envío a la AEAT | Cada registro, automático, por `VerifactuSOAP` | Solo si la AEAT lo pide con un requerimiento, por `RequerimientoSOAP` |
| Huella y encadenamiento | Sí | Sí |
| Firma de los registros | No se exige | XAdES-EPES, obligatoria |
| Registro de eventos | No (Orden, art. 3) | Sí: firmado, encadenado y con un resumen cada 6 horas |
| Errores de negocio al remitir | Rechazan el registro (`Incorrecto`) | Admisibles (`AceptadoConErrores`), salvo los de NIF o IDOtro |
| Registro enviado dos veces | Duplicado (3000) | Cada registro se da de alta como nuevo |
| Control de flujo | `TiempoEsperaEnvio` (60 s al principio) o lotes de hasta 1000 | La respuesta trae el campo; la AEAT no documenta si lo aplica |
| Consulta de lo enviado | `ConsultaFactuSistemaFacturacion` | No hay |
| Validar un registro sin guardarlo | No hay servicio | `ValRegistroNoVF` (no comprueba la firma) |
| Leyenda en la factura | «VERI\*FACTU» o «Factura verificable en la sede electrónica de la AEAT» | Ninguna |
| Cotejo del QR | `ValidarQR`: «Encontrada» o «No encontrada» | `ValidarQRNoVerifactu`: siempre «No contrastable» |
| Informe del simulador | Control de flujo, huella, cadena, rechazos, duplicados, reenvíos | Además: firma, requerimientos sin cerrar, envíos tras el cierre |

## Fuentes

- [Real Decreto 1007/2023](https://www.boe.es/buscar/act.php?id=BOE-A-2023-24840) (BOE-A-2023-24840, texto consolidado).
- [Orden HAC/1177/2024](https://www.boe.es/buscar/act.php?id=BOE-A-2024-22138) (BOE-A-2024-22138, texto consolidado): arts. 3, 4, 9, 14, 16 y 18.
- [Documentación técnica de la AEAT para desarrolladores](https://www.agenciatributaria.es/AEAT.desarrolladores/Desarrolladores/_menu_/Documentacion/Sistemas_Informaticos_de_Facturacion_y_Sistemas_VERI_FACTU/Sistemas_Informaticos_de_Facturacion_y_Sistemas_VERI_FACTU.html): descripción del servicio web, validaciones y errores, huella, firma, QR, validación «No VERI\*FACTU» y preguntas frecuentes. Versiones y SHA-256 en la [documentación del simulador](../docs/#fuentes).

Esta guía no es asesoramiento legal ni está avalada por la AEAT.
