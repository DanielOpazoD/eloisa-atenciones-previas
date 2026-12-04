/**
 * Canonical JSDoc domain contracts for Eloísa — Atenciones Previas.
 * Zero runtime cost (pure type documentation for editors and static analysis).
 */

/**
 * @typedef {Object} AttentionFlags
 * @property {boolean} esUrgencia
 * @property {boolean} esOdontologica
 * @property {boolean} esVacuna
 * @property {boolean} esAdministrativa
 * @property {boolean} esGrupal
 * @property {boolean} esEspontanea
 * @property {boolean} esIntegracion
 * @property {boolean} esAuge
 * @property {boolean} esENO
 * @property {boolean} enmendada
 * @property {boolean} abierta
 * @property {boolean} incompleta
 */

/**
 * @typedef {Object} Receta
 * @property {number} id
 * @property {string} tipo
 * @property {string} estado
 * @property {boolean} esExterna
 * @property {boolean} esHearts
 * @property {boolean} esDispositivo
 * @property {string} fechaGeneracion
 * @property {string} fechaProximoDespacho
 */

/**
 * @typedef {Object} Prescription
 * @property {number} id
 * @property {number} idReceta
 * @property {string} descripcion
 * @property {string} observacion
 * @property {boolean} suspendido
 * @property {boolean} esExterna
 * @property {Receta|null} receta
 */

/**
 * @typedef {Object} EmittedDocument
 * @property {"receta"|"orden"|"interconsulta"|"examen"|"atencion"} kind
 * @property {string} [subkind]
 * @property {string} code
 * @property {number} id
 * @property {number} attId
 * @property {number} idCita
 * @property {number} idUsuario
 * @property {boolean} [esExterna]
 * @property {string} [reportName]
 * @property {string} label
 * @property {string} sublabel
 * @property {string} patientName
 * @property {string} fileName
 */

/**
 * @typedef {Object} CleanControlItem
 * @property {"control"|"indicacion"|"orden"} kind
 * @property {string} main
 * @property {string} sub
 * @property {boolean} prioridadAlta
 * @property {number} [cuantosDiasMas]
 * @property {string} [fechaSugerida]
 */

/**
 * @typedef {Object} Attention
 * @property {number} id
 * @property {number} idCita
 * @property {number} idNodo
 * @property {number} idUsuario
 * @property {string} fechaRaw
 * @property {number} fechaTs
 * @property {string} fechaDisplay
 * @property {string} fechaShort
 * @property {string} horaShort
 * @property {string} patientName
 * @property {string} rutRaw
 * @property {string} rutFormatted
 * @property {string} [birthDateRaw]
 * @property {string} [birthDateDisplay]
 * @property {string} ageText
 * @property {string} sexLabel
 * @property {string} tipoDeAtencion
 * @property {number} estadoAtencion
 * @property {number} idEstadoPacienteCita
 * @property {Array<{id:number, nombre:string, instrumento:string, idInstrumento?:number}>} funcionarios
 * @property {Array<{id:number, motivo:string, historia:string, etapa:string}>} anamnesis
 * @property {Array<{id:number, label:string, clasificacion:string, descripcion:string, esAuge:boolean, esENO:boolean}>} diagnosticos
 * @property {Prescription[]} prescripciones
 * @property {Receta[]} recetas
 * @property {AttentionFlags} flags
 * @property {boolean} docsHydrated
 * @property {boolean} detailLoaded
 * @property {boolean} detailLoading
 * @property {string} detailError
 * @property {string} searchIndex
 */

/**
 * @typedef {Object} SanitizedSession
 * @property {boolean} loggedIn
 * @property {number} [nodeId]
 * @property {string} [nodeName]
 * @property {number} [fnpId]
 * @property {string} [doctorName]
 * @property {string[]} [instruments]
 * @property {string} [url]
 */

/**
 * @typedef {Object} BridgeResponse
 * @property {boolean} ok
 * @property {string} [code]
 * @property {string} [error]
 * @property {SanitizedSession} [session]
 */

export {};
