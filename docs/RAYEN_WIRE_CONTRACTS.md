# Contratos Externos Capturados de Escritura — Eloísa / Rayen

Esquemas HTTP observados en consultas reales de Eloísa (`/API/api/rayen/`) aún no implementados en código. Todos los valores son 100 % estructurales (cero PHI).

Headers estándar (`std`): `Authorization: Bearer <token>`, `NodeId`, `Producto: 5`, `VersionProducto: 2`, `X-Sec-Ch-Nuf: <fnpId>`, `Content-Type: application/json; charset=utf-8`.

## 1. `PUT FichaClinica/OrdenAtencionInterna/<IdOA>` (headers: `std`)

Body: arreglo de 1 elemento (`[oa]`). Registra o actualiza la orden de control interno (próximo control).

```json
[
  {
    "Id": 0,
    "IdAtencion": 0,
    "IdUsuarioAps": 0,
    "IdInstrumento": 7,
    "IdFuncionarioRegistrador": 0,
    "FechaEmision": "YYYYMMDD HHmmss",
    "CuantosDiasMas": 3,
    "IdIntervalo": 2,
    "FechaSugerida": "YYYYMMDD HHmmss",
    "PrioridadAlta": false,
    "Motivo": "string",
    "Estado": 1,
    "EsBorrado": false,
    "EsNuevo": false,
    "EsModificado": true,
    "TimeStamp": "<token-concurrencia-oa>"
  }
]
```

> `CuantosDiasMas` + `IdIntervalo` expresan la unidad del intervalo (p. ej., `IdIntervalo: 2` = meses, con `FechaSugerida` precalculada respecto a `FechaEmision`).

## 2. `PUT Farmacia/Receta/<IdReceta>` (headers: `std`)

Body: arreglo de 1 elemento (`[receta]`). Soporta receta externa/morbilidad (`IdTipoReceta: 1`, `EsExterna: true`, `Periodicidad: 1`) y crónica/interna (`IdTipoReceta: 2`, `EsExterna: false`, `Periodicidad: 30`).
Campos clave: `Id`, `IdAtencion`, `IdCita`, `IdNodo`, `IdUsuarioAps`, `IdInstitucionPrevisional`, `IdFuncionarioPrestador`, `IdFuncionarRegistrador`, `IdTipoReceta`, `EsExterna`, `Periodicidad`, `Estado: 1`, `FechaGeneracion`, `TerminoVigencia`, `FechaProximoDespacho`, `FechaCita`, `EsNuevo: false`, `EsModificado: true`, `EsBorrado: false`, `TimeStamp`, `Prescripciones: [{ Id, IdArticulo, IdArticuloGenerico, IdUnidadAdministracion, IdDiagnostico, Articulo, DescripcionArticulo, Descripcion, Observacion, DosisUnitaria, Intervalo, TipoUnidadIntervalo, Duracion, TipoUnidadDuracion, CantidadPorPrescripcion, ADespacharPorPeriodicidad, TotalRecetado, TotalADespachar, SaldoPendiente, FechaProximoDespacho, EsNuevo, EsModificado, EsBorrado, TimeStamp }]`.
Códigos observados: `TipoUnidadIntervalo: 3` (horas), `TipoUnidadDuracion: 6` (meses), `Estado: 1` (activa).

## 3. `PUT FichaClinica/Atencion/<IdAtencion>` (headers: `std`)

Body: arreglo de 1 elemento (`[atencion]`) con `Estado: 1`, `Anamnesis`, `MotivoConsulta`, `HistoriaEnfermedad` y el último `TimeStamp` de `PUT Anamnesis`. Devuelve nuevo `TimeStamp` requerido para cierre.

## 4. `PUT FichaClinica/AtencionCambioEstadoCita` (headers: `std` + `X-Sec-Ch-Ux`)

Body: objeto único (no arreglo): `{ "IdEstadoCita": 5, "Entidades": [{ ...Atencion, "Estado": 2, "IdEstadoCita": 0, "EsBorrado": false, "TimeStamp": "<ultimo-TimeStamp>" }] }`. Cierra atómicamente la atención (`Estado: 2`) y completa la cita (`IdEstadoCita: 5`).

## 5. Invariantes de Escritura Clínica

1. **Concurrencia optimista (`TimeStamp`):** leer registro vigente, propagar `TimeStamp` de cada respuesta al siguiente `PUT` y abortar ante conflicto (`409`) sin sobrescribir.
2. **Elegibilidad estricta:** solo atenciones abiertas (`Estado === 1`) del propio profesional (`IdFuncionarioPrestador === session.fnpId`).
3. **Idempotencia *single-flight*:** bloquear doble envío en UI y puente.
4. **Doble confirmación al cerrar:** mostrar resumen verificable antes de `AtencionCambioEstadoCita` sin falsificar headers del cliente.
5. **Reconciliación inmediata:** invalidar caché RAM del `IdAtencion` y refrescar `store` y `session-cache`.
