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
 * @typedef {Object} TextClinicalItem
 * @property {number} id
 * @property {string} text
 * @property {string} extra
 * @property {string} fecha
 */

/**
 * @typedef {Object} Antecedentes
 * @property {TextClinicalItem[]} alergias
 * @property {TextClinicalItem[]} medicos
 * @property {TextClinicalItem[]} quirurgicos
 * @property {TextClinicalItem[]} familiares
 * @property {TextClinicalItem[]} habitos
 * @property {TextClinicalItem[]} factoresRiesgo
 * @property {TextClinicalItem[]} acuerdos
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
 * @property {number} [duracion]
 * @property {number} [tipoUnidadDuracion]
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
 * @property {string} [fechaEmision]
 * @property {string} [duracion]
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
 * @typedef {Object} ClinicalFormSubcategory
 * @property {string} nombre
 * @property {Array<{etiqueta: string, valor: string}>} campos
 * @property {ClinicalFormSubcategory[]} subcategorias
 * @property {string} [titulo]
 * @property {Array<{label?: string, valor?: string}>} [items]
 */

/**
 * @typedef {Object} ClinicalFormRecord
 * @property {string} nombre
 * @property {string} fechas
 * @property {ClinicalFormSubcategory[]} secciones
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
 * @property {string} [fechaCitaShort]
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
 * @property {string} [appointmentStatus]
 * @property {string} [appointmentStatusLabel]
 * @property {boolean} [isScheduledOnly]
 * @property {string} [razonCita]
 * @property {string} [tipoCupo]
 * @property {string} [horaLlegada]
 * @property {string} [horaLlamada]
 * @property {Array<{id:number, nombre:string, instrumento:string, idInstrumento?:number}>} funcionarios
 * @property {Array<{id:number, motivo:string, historia:string, etapa:string}>} anamnesis
 * @property {Array<{id:number, label:string, clasificacion:string, descripcion:string, esAuge:boolean, esENO:boolean}>} diagnosticos
 * @property {Prescription[]} prescripciones
 * @property {TextClinicalItem[]} tratamientoPaciente
 * @property {Receta[]} recetas
 * @property {Array<{id?:number, descripcion?:string, instrumento?:string}>} [actividades]
 * @property {TextClinicalItem[]} indicaciones
 * @property {Array<{id:number, motivo:string, cuantosDiasMas:number, fechaSugerida:string, prioridadAlta:boolean}>} ordenAtencionInterna
 * @property {TextClinicalItem[]} ordenesAtencion
 * @property {TextClinicalItem[]} examenesSolicitados
 * @property {Array<string|{id:number, descripcion:string, reportName?:string}>} ordenesLaboratorio
 * @property {Array<{id:number, descripcion:string, estado:string}>} pruebasDiagnosticas
 * @property {TextClinicalItem[]} examenesFisicos
 * @property {Array<{id:number, descripcion:string, tieneContrarreferencias:boolean}>} especialidadesDerivadas
 * @property {Array<{id:number, idNodo:number, idAtencion:number, idUsuario:number, fileName:string, pathAzure:string, fechaRaw:string, fechaTs:number, fechaShort:string, origen:string, comentario:string, sizeKb:number, sizeLabel:string, restricted:boolean, isPdf:boolean, isImage:boolean, studyType:{category:string, label:string, shortLabel:string, tone:string, isSpecific:boolean}}>} [archivosAdjuntos]
 * @property {ClinicalFormRecord[]} formulariosRealizados
 * @property {Array<{fecha:string, funcionario:string, texto:string}>} [evolucionUrgencia]
 * @property {Array<{nivel:string, funcionario?:string, fecha:string, motivo:string}>} [categorizacionUrgencia]
 * @property {Antecedentes} antecedentes
 * @property {Array<{funcionario:string, fecha:string, motivo:string, justificacion:string}>} enmendaciones
 * @property {string[]} licencias
 * @property {string} observacionPostCierre
 * @property {string} fechaPostCierre
 * @property {string} observacionGrupal
 * @property {AttentionFlags} flags
 * @property {boolean} docsHydrated
 * @property {boolean} detailLoaded
 * @property {boolean} detailLoading
 * @property {string} detailError
 * @property {string} searchIndex
 */

/**
 * @typedef {Object} OrderPatientDraft
 * @property {number} attentionId
 * @property {string} name
 * @property {string} run
 * @property {string} birthDate
 * @property {string} fallbackAge
 * @property {string} sexLabel
 * @property {string} ficha
 * @property {string} diagnosis
 * @property {string} physician
 * @property {string} procedencia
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

/**
 * @typedef {Object} DeidentificationAudit
 * @property {boolean} safe
 * @property {number} redactionsCount
 * @property {Record<string, number>} byCategory
 * @property {string[]} warnings
 */

/**
 * @typedef {"anthropic"|"openai"|"deepseek"} AiProviderId
 */

/**
 * @typedef {Object} AiCompletionResult
 * @property {boolean} ok
 * @property {string} [text]
 * @property {AiProviderId} [provider]
 * @property {string} [model]
 * @property {{ inputTokens: number, outputTokens: number }} [usage]
 * @property {number} [latencyMs]
 * @property {string} [code]
 * @property {string} [error]
 */

export {};
