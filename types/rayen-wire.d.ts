/**
 * Executable HTTP write wire contracts for Eloísa / Rayen (`/API/api/rayen/`).
 * Ambient TypeScript definitions validated by `tsc -p jsconfig.json` and
 * `tsc -p jsconfig.json` with zero build step and zero runtime cost.
 *
 * All wire payloads below were captured from live Eloísa consultations; values
 * here are 100% structural (zero PHI).
 */

/** Rayen wire date-time format: `"YYYYMMDD HHmmss"` (e.g. `"20261207 093000"`). */
type RayenDateTimeString = string;

/** Standard Rayen HTTP headers required for clinical PUT writes (`std`). */
interface RayenStandardHeaders {
  readonly Authorization: `Bearer ${string}`;
  readonly NodeId: string;
  readonly Producto: "5";
  readonly VersionProducto: "2";
  readonly "X-Sec-Ch-Nuf": string;
  readonly "Content-Type": "application/json; charset=utf-8";
}

/** Extended Rayen headers required only by `PUT FichaClinica/AtencionCambioEstadoCita`. */
interface RayenCloseHeaders extends RayenStandardHeaders {
  readonly "X-Sec-Ch-Ux": string;
}

/**
 * 0. `PUT /API/api/rayen/FichaClinica/Anamnesis/<IdAtencion>` (implemented in `lib/rayen-contracts.js`).
 * Body MUST be a 1-element tuple `[anamnesis]`.
 */
interface RayenAnamnesisPutWire {
  readonly Id: number;
  readonly IdAtencion: number;
  readonly IdCita: number;
  readonly IdUsuarioAps: number;
  readonly IdFuncionarioPrestador: number;
  readonly IdFuncionarioRegistrador: number;
  readonly IdInstrumento: number;
  readonly IdNodo: number;
  readonly IdInstitucionPrevisional: number;
  readonly IdSector: number;
  readonly FechaYHoraInicio: string;
  readonly FechaYHoraTermino: RayenDateTimeString;
  readonly EdadUsuarioAps: string;
  readonly EdadGestacional: number;
  readonly EvaluacionMedicoLegal: number;
  readonly LactanciaMaterna: boolean;
  readonly Etapa: number;
  readonly EsEspontanea: boolean;
  readonly EsOdontologica: boolean;
  readonly EsNuevo: false;
  readonly EsModificado: true;
  readonly TimeStamp: string;
  readonly Anamnesis: {
    readonly MotivoConsulta: string;
    readonly HistoriaEnfermedad: string;
  };
}

/** Required 1-element array envelope for `PUT FichaClinica/Anamnesis/<IdAtencion>`. */
type RayenAnamnesisPutBody = readonly [RayenAnamnesisPutWire];

/**
 * 1. `PUT /API/api/rayen/FichaClinica/OrdenAtencionInterna/<IdOA>` (headers: `RayenStandardHeaders`).
 * Body MUST be a 1-element tuple `[oa]`. Registers or updates an internal follow-up order.
 * Note: `CuantosDiasMas` + `IdIntervalo` encode the interval unit (e.g., `IdIntervalo: 2` = months,
 * with `FechaSugerida` precalculated relative to `FechaEmision`).
 */
interface RayenOrdenAtencionWire {
  readonly Id: number;
  readonly IdAtencion: number;
  readonly IdUsuarioAps: number;
  readonly IdInstrumento: number;
  readonly IdFuncionarioRegistrador: number;
  readonly FechaEmision: RayenDateTimeString;
  readonly CuantosDiasMas: number;
  readonly IdIntervalo: number;
  readonly FechaSugerida: RayenDateTimeString;
  readonly PrioridadAlta: boolean;
  readonly Motivo: string;
  readonly Estado: number;
  readonly EsBorrado: false;
  readonly EsNuevo: false;
  readonly EsModificado: true;
  readonly TimeStamp: string;
}

/** Required 1-element array envelope for `PUT FichaClinica/OrdenAtencionInterna/<IdOA>`. */
type RayenOrdenAtencionPutBody = readonly [RayenOrdenAtencionWire];

/**
 * 1b. `POST /API/api/rayen/FichaClinica/OrdenAtencionInterna` (headers: `RayenStandardHeaders`).
 * Body MUST be a 1-element tuple `[oa]` with `Id: 0`, `EsNuevo: true`, `EsModificado: false`,
 * `TimeStamp: ""`. Verified `IdIntervalo` codes: `0` = days, `2` = months.
 */
interface RayenOrdenAtencionCreateWire {
  readonly Id: 0;
  readonly IdAtencion: number;
  readonly IdUsuarioAps: number;
  readonly IdInstrumento: number;
  readonly FechaEmision: RayenDateTimeString;
  readonly CuantosDiasMas: number;
  readonly IdIntervalo: 0 | 2 | number;
  readonly FechaSugerida: RayenDateTimeString;
  readonly PrioridadAlta: boolean;
  readonly Motivo: string;
  readonly Estado: 1;
  readonly EsBorrado: false;
  readonly EsNuevo: true;
  readonly EsModificado: false;
  readonly TimeStamp: "";
}

/** Required 1-element array envelope for `POST FichaClinica/OrdenAtencionInterna`. */
type RayenOrdenAtencionCreateBody = readonly [RayenOrdenAtencionCreateWire];

/**
 * Response envelope of `GET /API/api/rayen/FichaClinica/RecuperarAtencion/<IdAtencion>`.
 */
interface RayenRecuperarAtencionWire {
  readonly diagnosis?: readonly Record<string, unknown>[];
  readonly prescriptions?: readonly Record<string, unknown>[];
  readonly activity?: readonly Record<string, unknown>[];
  readonly attentionOrder?: readonly Record<string, unknown>[];
  readonly interconsultation?: readonly Record<string, unknown>[];
  readonly anamnesis?: Record<string, unknown> | null;
}

/**
 * Nested prescription line inside `RayenRecetaWire.Prescripciones`.
 * Observed codes: `TipoUnidadIntervalo: 3` (hours), `TipoUnidadDuracion: 6` (months).
 */
interface RayenPrescripcionWire {
  readonly Id: number;
  readonly IdArticulo: number;
  readonly IdArticuloGenerico: number;
  readonly IdUnidadAdministracion: number;
  readonly IdDiagnostico: number;
  readonly Articulo: string;
  readonly DescripcionArticulo: string;
  readonly Descripcion: string;
  readonly Observacion: string;
  readonly DosisUnitaria: number;
  readonly Intervalo: number;
  readonly TipoUnidadIntervalo: number;
  readonly Duracion: number;
  readonly TipoUnidadDuracion: number;
  readonly CantidadPorPrescripcion: number;
  readonly ADespacharPorPeriodicidad: number;
  readonly TotalRecetado: number;
  readonly TotalADespachar: number;
  readonly SaldoPendiente: number;
  readonly FechaProximoDespacho: RayenDateTimeString;
  readonly EsNuevo: boolean;
  readonly EsModificado: boolean;
  readonly EsBorrado: boolean;
  readonly TimeStamp: string;
}

/**
 * 2. `PUT /API/api/rayen/Farmacia/Receta/<IdReceta>` (headers: `RayenStandardHeaders`).
 * Body MUST be a 1-element tuple `[receta]`.
 * Supports external/morbidity (`IdTipoReceta: 1`, `EsExterna: true`, `Periodicidad: 1`)
 * and chronic/internal (`IdTipoReceta: 2`, `EsExterna: false`, `Periodicidad: 30`).
 * Note: Rayen API literally spells `IdFuncionarRegistrador` (missing `io`).
 */
interface RayenRecetaWire {
  readonly Id: number;
  readonly IdAtencion: number;
  readonly IdCita: number;
  readonly IdNodo: number;
  readonly IdUsuarioAps: number;
  readonly IdInstitucionPrevisional: number;
  readonly IdFuncionarioPrestador: number;
  readonly IdFuncionarRegistrador: number;
  readonly IdTipoReceta: 1 | 2 | number;
  readonly EsExterna: boolean;
  readonly Periodicidad: number;
  readonly Estado: 1 | number;
  readonly FechaGeneracion: RayenDateTimeString;
  readonly TerminoVigencia: RayenDateTimeString;
  readonly FechaProximoDespacho: RayenDateTimeString;
  readonly FechaCita: RayenDateTimeString;
  readonly EsNuevo: false;
  readonly EsModificado: true;
  readonly EsBorrado: false;
  readonly TimeStamp: string;
  readonly Prescripciones: readonly RayenPrescripcionWire[];
}

/** Required 1-element array envelope for `PUT Farmacia/Receta/<IdReceta>`. */
type RayenRecetaPutBody = readonly [RayenRecetaWire];

/**
 * 2b. `POST /API/api/rayen/Farmacia/Recetas/` (note plural + trailing slash, headers: `RayenStandardHeaders`).
 * Body MUST be a 1-element tuple `[receta]` with `EsNuevo: true`, `EsBorrado: false`, `Estado: 1`,
 * and validated `Articulo` objects fetched from `GET Abastecimiento/ArticuloValidado/<IdNodo>`.
 */
interface RayenRecetaCreateWire {
  readonly IdTipoReceta: string | number;
  readonly IdAtencion: number;
  readonly IdCita: number;
  readonly IdNodo: number;
  readonly IdUsuarioAps: number;
  readonly IdInstitucionPrevisional: number;
  readonly IdFuncionarioPrestador: number;
  readonly IdFuncionarRegistrador: number;
  readonly NombreFuncionarioPrestador: string;
  readonly RutFuncionarioPrestador: string;
  readonly NombreUsuarioAps: string;
  readonly RutUsuarioAps: string;
  readonly RutResponsable: string;
  readonly NumeroIdentificacion: string;
  readonly EdadUsuario: string;
  readonly EtapaReceta: string;
  readonly EsExterna: boolean;
  readonly Periodicidad: number;
  readonly Estado: 1;
  readonly FechaGeneracion: RayenDateTimeString;
  readonly TerminoVigencia: RayenDateTimeString;
  readonly FechaProximoDespacho: RayenDateTimeString;
  readonly FechaCita: RayenDateTimeString;
  readonly FolioRecetaCheque: string;
  readonly EsNuevo: true;
  readonly EsBorrado: false;
  readonly Prescripciones: readonly Record<string, unknown>[];
}

/** Required 1-element array envelope for `POST Farmacia/Recetas/`. */
type RayenRecetaCreateBody = readonly [RayenRecetaCreateWire];

/**
 * 3. `PUT /API/api/rayen/FichaClinica/Atencion/<IdAtencion>` (headers: `RayenStandardHeaders`).
 * Body MUST be a 1-element tuple `[atencion]` with `Estado: 1` and the latest `TimeStamp`
 * returned by `PUT Anamnesis`. Returns the fresh `TimeStamp` required to close the encounter.
 */
interface RayenAtencionPutWire {
  readonly Id: number;
  readonly IdAtencion: number;
  readonly IdCita: number;
  readonly IdUsuarioAps: number;
  readonly IdFuncionarioPrestador: number;
  readonly IdFuncionarioRegistrador: number;
  readonly IdInstrumento: number;
  readonly IdNodo: number;
  readonly IdInstitucionPrevisional: number;
  readonly IdSector: number;
  readonly Estado: 1;
  readonly Anamnesis: string | { readonly MotivoConsulta: string; readonly HistoriaEnfermedad: string };
  readonly MotivoConsulta: string;
  readonly HistoriaEnfermedad: string;
  readonly EsBorrado: false;
  readonly EsNuevo: false;
  readonly EsModificado: true;
  readonly TimeStamp: string;
}

/** Required 1-element array envelope for `PUT FichaClinica/Atencion/<IdAtencion>`. */
type RayenAtencionPutBody = readonly [RayenAtencionPutWire];

/**
 * 4. `PUT /API/api/rayen/FichaClinica/AtencionCambioEstadoCita` (headers: `RayenCloseHeaders`).
 * Atomically closes the encounter (`Estado: 2`) and completes the appointment (`IdEstadoCita: 5`).
 * Body MUST be a single object (NOT an array) wrapping `Entidades: readonly [atencion]`.
 */
interface RayenAtencionCloseWire extends Omit<RayenAtencionPutWire, "Estado"> {
  readonly Estado: 2;
  readonly IdEstadoCita: 0;
  readonly EsBorrado: false;
  readonly TimeStamp: string;
}

/** Required single-object envelope for `PUT FichaClinica/AtencionCambioEstadoCita`. */
interface RayenAtencionCambioEstadoCitaBody {
  readonly IdEstadoCita: 5;
  readonly Entidades: readonly [RayenAtencionCloseWire];
}

/** Lookup map of all Rayen clinical PUT write contracts (method, headers, exact body shape). */
interface RayenWriteContractMap {
  readonly "FichaClinica/Anamnesis/<IdAtencion>": {
    readonly method: "PUT";
    readonly headers: RayenStandardHeaders;
    readonly body: RayenAnamnesisPutBody;
  };
  readonly "FichaClinica/OrdenAtencionInterna": {
    readonly method: "POST";
    readonly headers: RayenStandardHeaders;
    readonly body: RayenOrdenAtencionCreateBody;
  };
  readonly "FichaClinica/OrdenAtencionInterna/<IdOA>": {
    readonly method: "PUT";
    readonly headers: RayenStandardHeaders;
    readonly body: RayenOrdenAtencionPutBody;
  };
  readonly "DELETE FichaClinica/OrdenAtencionInterna/<IdOA>": {
    readonly method: "DELETE";
    readonly headers: RayenStandardHeaders;
    readonly body: undefined;
  };
  readonly "Farmacia/Recetas/": {
    readonly method: "POST";
    readonly headers: RayenStandardHeaders;
    readonly body: RayenRecetaCreateBody;
  };
  readonly "Farmacia/Receta/<IdReceta>": {
    readonly method: "PUT";
    readonly headers: RayenStandardHeaders;
    readonly body: RayenRecetaPutBody;
  };
  readonly "DELETE Farmacia/Receta/<IdReceta>/0": {
    readonly method: "DELETE";
    readonly headers: RayenStandardHeaders;
    readonly body: undefined;
  };
  readonly "FichaClinica/Atencion/<IdAtencion>": {
    readonly method: "PUT";
    readonly headers: RayenStandardHeaders;
    readonly body: RayenAtencionPutBody;
  };
  readonly "FichaClinica/AtencionCambioEstadoCita": {
    readonly method: "PUT";
    readonly headers: RayenCloseHeaders;
    readonly body: RayenAtencionCambioEstadoCitaBody;
  };
}
