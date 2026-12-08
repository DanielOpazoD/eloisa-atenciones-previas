# Invariantes de Escritura Clínica — Eloísa / Rayen

Los esquemas HTTP exactos de los endpoints `PUT` de escritura (`/API/api/rayen/`) — encabezados, nombres literales de campo, banderas (`EsNuevo`, `EsModificado`, `EsBorrado`) y envolturas (`[entidad]` vs `{ IdEstadoCita, Entidades }`) — viven como **tipos ejecutables verificados por `tsc`** en [`types/rayen-wire.d.ts`](../types/rayen-wire.d.ts) (`RayenWriteContractMap`).

## Invariantes de Comportamiento en Runtime (No Verificables Solo por Tipos)

1. **Concurrencia optimista (`TimeStamp`):** leer el registro vigente antes de editar, propagar el `TimeStamp` devuelto por cada respuesta al siguiente `PUT` (p. ej., `PUT Anamnesis` → `PUT Atencion` → `PUT AtencionCambioEstadoCita`) y abortar ante conflicto HTTP `409` sin sobrescribir datos.
2. **Elegibilidad estricta:** permitir escritura solo en atenciones abiertas (`Estado === 1`) del propio profesional (`IdFuncionarioPrestador === session.fnpId`).
3. **Idempotencia *single-flight*:** bloquear envíos concurrentes por doble clic tanto en UI como en el puente (`content.js`).
4. **Doble confirmación al cerrar:** mostrar resumen verificable al clínico antes de invocar `PUT FichaClinica/AtencionCambioEstadoCita`, sin falsificar headers del cliente.
5. **Reconciliación inmediata:** invalidar la caché RAM del `IdAtencion` modificado y refrescar `store` y `session-cache`.
