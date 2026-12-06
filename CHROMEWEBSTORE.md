# Atenciones Previas en Chrome Web Store

## Acceso opcional a SYSLAB

| Permiso | Tipo | Justificación |
| --- | --- | --- |
| `https://elm-rented-cinnamon.ngrok-free.dev/*` | `optional_host_permissions` | Permite consultar órdenes de laboratorio, resultados y PDF del paciente seleccionado. Chrome solicita este permiso cuando el usuario elige autorizar SYSLAB. |

## Privacidad y uso de datos de SYSLAB

| Tipo de dato | Uso |
| --- | --- |
| Identificador del paciente | El cuerpo del RUT se envía por HTTPS al puente del hospital, a través de ngrok, cuando el usuario pide consultar las órdenes. |
| Datos de salud | El puente devuelve órdenes, resultados e informes PDF para el panel y el visor. La función no incorpora estos datos a cachés persistentes ni los sincroniza. El usuario puede descargar un PDF desde el visor. |
| Datos de autenticación | La clave proporcionada por el usuario se utiliza para autenticar las solicitudes al puente. Se guarda en memoria de sesión y puede retirarse desde el panel. |

## Historial

| Cambio | Estado |
| --- | --- |
| Acceso opcional a órdenes, resultados y PDF de SYSLAB | Pendiente de publicación |
