/**
 * Pure catalog builder for Side Panel `Ctrl/Cmd + K` commands,
 * extracted from `ui/command-palette.js`.
 * Zero DOM dependencies, zero direct `state.*` mutations, zero explicit `any`.
 */

/**
 * @import { StoreAttention } from "./store-reconcilers.js"
 * @typedef {{
 *   id: string,
 *   icon: string,
 *   title: string,
 *   subtitle?: string,
 *   keywords?: string,
 *   group?: string,
 *   run: () => void,
 * }} CommandPaletteItem
 * @typedef {{
 *   openSummary: (att: StoreAttention) => void,
 *   clinicalAction: (att: StoreAttention, action: string) => void,
 *   openExalabSession?: () => void,
 *   openRxText: (att: StoreAttention) => void,
 *   openFullHistory: (att: StoreAttention) => void,
 *   printOption: (att: StoreAttention, mode: string) => void,
 *   copyRut: (rutConDv: string) => void,
 *   toggleTimeline: () => void,
 *   backToMine: () => void,
 *   toggleOpenOnly: () => void,
 *   toggleFollowPatient: () => void,
 *   focusSearch: () => void,
 *   togglePrivacyMode: () => void,
 *   cycleTheme?: () => void,
 *   toggleDensity?: () => void,
 *   toggleExpand: () => void,
 *   toggleFilters: () => void,
 *   refresh: () => void,
 *   loadUpcoming?: () => void,
 *   preparePreconsult?: (att: StoreAttention) => void,
 *   openClinicalTasks?: (att?: StoreAttention | null) => void,
 *   openSettings?: () => void,
 *   exportDrugArsenal?: () => void,
 *   showHealthStatus?: () => void,
 * }} SidePanelCommandActions
 */

/**
 * Pure catalog builder for Side Panel `Ctrl/Cmd + K` commands.
 * Centralizes command definitions out of `sidepanel.js` so they remain easy to test and maintain.
 * @param {{
 *   state: ReturnType<typeof import("./store.js").createStore>["state"],
 *   activeAttention: StoreAttention | null | undefined,
 *   openCount?: number,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   actions: SidePanelCommandActions,
 * }} ctx
 * @returns {CommandPaletteItem[]}
 */
export function buildSidePanelCommands({
  state,
  activeAttention: att,
  openCount = 0,
  clinical,
  actions,
}) {
  /** @type {CommandPaletteItem[]} */
  const cmds = [];

  if (att) {
    if (clinical.canEditAttentionAnamnesis(att, state.session)) {
      cmds.push(
        {
          id: "edit-anamnesis",
          group: "Atención abierta",
          icon: "edit",
          title: "Editar anamnesis en Eloísa",
          subtitle: "Guardado directo sobre atención abierta",
          keywords: "anamnesis editar guardar",
          run: () => actions.clinicalAction(att, "edit-anamnesis"),
        },
        {
          id: "rayen-lab",
          group: "Atención abierta",
          icon: "flask",
          title: "Laboratorio interno en Eloísa",
          subtitle: "Combos locales · historial anti-duplicados · emitir o eliminar",
          keywords: "laboratorio interno rayen combos sangre perfiles pscv emitir",
          run: () => actions.clinicalAction(att, "rayen-lab"),
        },
        {
          id: "rayen-oap",
          group: "Atención abierta",
          icon: "scan",
          title: "EDA / Imágenes / Procedimientos en Eloísa",
          subtitle: "Orden OAP directa · alerta ASA/consentimiento · historial previo",
          keywords: "eda endoscopia gastroduodenoscopia colonoscopia imagenes tac eco oap procedimiento asa",
          run: () => actions.clinicalAction(att, "rayen-oap"),
        },
        {
          id: "sic-interconsult",
          group: "Atención abierta",
          icon: "arrowRight",
          title: "Interconsulta (SIC) en Eloísa",
          subtitle: "Pre-redactar fundamentos, elegir destino SSMO y emitir",
          keywords: "sic interconsulta derivar especialidad ssmo referencia",
          run: () => actions.clinicalAction(att, "sic-interconsult"),
        },
        {
          id: "encounter-control",
          group: "Atención abierta",
          icon: "calendar",
          title: "Actividad, GES, control y cierre",
          subtitle: "Registrar actividad, verificar GES, OA interna y cerrar",
          keywords: "actividad ges control orden atencion interna oa cerrar finalizar cita",
          run: () => actions.clinicalAction(att, "encounter-control"),
        }
      );
    }

    cmds.push(
      {
        id: "patient-summary",
        group: "Consulta y resultados",
        icon: "clipboard",
        title: "Resumen clínico del paciente (sin IA)",
        subtitle: "Previsión · Teléfono · Alergias · Dx · Fármacos · Adjuntos",
        keywords:
          "resumen ficha consolidado alergias diagnosticos farmacos adjuntos telefono prevision",
        run: () => actions.openSummary(att),
      },
      {
        id: "unified-results",
        group: "Consulta y resultados",
        icon: "list",
        title: "Resultados del paciente (todos)",
        subtitle: "Bandeja unificada SYSLAB + Exalab SSMO + MMRAD + Hospitalizaciones + DAU",
        keywords:
          "resultados todos unificado bandeja syslab exalab mmrad hospitalizacion epicrisis fichamedico urgencia dau laboratorio imagenes cronologia",
        run: () => actions.clinicalAction(att, "unified-results"),
      },
      {
        id: "syslab",
        group: "Consulta y resultados",
        icon: "flask",
        title: "Resultados Lab SYSLAB",
        subtitle: "Exámenes de laboratorio · Comparar evolución · PDF oficial",
        keywords: "syslab laboratorio resultados examenes sangre hemograma creatinina pcr tsh pdf evolucion",
        run: () => actions.clinicalAction(att, "syslab"),
      },
      {
        id: "exalab",
        group: "Consulta y resultados",
        icon: "flask",
        title: "Resultados Exalab SSMO",
        subtitle: "Folios y PDF oficial",
        keywords: "exalab ssmo laboratorio resultados examenes folios pdf salud oriente",
        run: () => actions.clinicalAction(att, "exalab"),
      },
      {
        id: "mmrad",
        group: "Consulta y resultados",
        icon: "xray",
        title: "Imágenes e informes MMRAD",
        subtitle: "Estudios radiológicos · Informes copiables · Universitas",
        keywords: "mmrad radiologia informes tac rx eco dicom universitas imagenes resultados",
        run: () => actions.clinicalAction(att, "mmrad"),
      },
      {
        id: "fichamedico",
        group: "Consulta y resultados",
        icon: "hospital",
        title: "Informes de hospitalización (Ficha Médico)",
        subtitle: "Epicrisis médica, enfermería, historial completo y cuidados farmacológicos",
        keywords: "hospitalizacion epicrisis alta enfermeria historial fichamedico rayen informes pdf imprimir",
        run: () => actions.clinicalAction(att, "fichamedico"),
      },
      {
        id: "urgencia",
        group: "Consulta y resultados",
        icon: "pulse",
        title: "Informes de urgencia DAU (SaludEnRed)",
        subtitle: "Atenciones de urgencia · PDF DAU oficial · texto copiable",
        keywords: "urgencia urgencias dau saludenred emergencia informes pdf imprimir",
        run: () => actions.clinicalAction(att, "urgencia"),
      },
      {
        id: "visor-ssmo",
        group: "Consulta y resultados",
        icon: "external",
        title: "Visor Clínico SSMO (1 clic)",
        subtitle: "Abrir historial de red SSMO autenticado desde Eloísa",
        keywords: "visor ssmo saludoriente red hospitalario ficha externa",
        run: () => actions.clinicalAction(att, "visor-ssmo"),
      },
      {
        id: "ai",
        group: "Consulta y resultados",
        icon: "spark",
        title: "Asistente IA (sin ID)",
        subtitle: "Resumen · Evolución · Fármacos · API",
        keywords: "ia inteligencia artificial resumen borrador",
        run: () => actions.clinicalAction(att, "ai"),
      }
    );

    if (state.mode !== "patientHistory") {
      cmds.push({
        id: "history",
        group: "Consulta y resultados",
        icon: "history",
        title: "Ver historial completo del paciente",
        subtitle: "Todas las atenciones y cronología",
        keywords: "historial ficha cronologia",
        run: () => actions.openFullHistory(att),
      });
    }

    const rutConDv = att.rutRaw || clinical.normalizeRut(att.rutFormatted);
    if (rutConDv) {
      cmds.push({
        id: "copy-rut",
        group: "Consulta y resultados",
        icon: "copy",
        title: `Copiar RUN (${rutConDv})`,
        subtitle: "Sin puntos ni guion (RUTCONDV)",
        keywords: "copiar run rut",
        run: () => actions.copyRut(rutConDv),
      });
    }

    cmds.push(
      {
        id: "prescription-renewal",
        group: "Recetas y documentos",
        icon: "pill",
        title: "Recetas crónicas y renovación",
        subtitle: "Alertas de vigencia · ajuste posología · emitir en Eloísa",
        keywords: "recetas cronicas renovar vigencia farmacos vencimiento prescripcion",
        run: () => actions.clinicalAction(att, "prescription-renewal"),
      },
      {
        id: "rx-schedule",
        group: "Recetas y documentos",
        icon: "sun",
        title: "Recetario gráfico de horarios (lectura fácil)",
        subtitle: "Mañana · Mediodía · Noche · Español o bilingüe Rapa Nui",
        keywords: "recetario grafico horarios paciente adulto mayor polifarmacia rapa nui imprimir",
        run: () => actions.clinicalAction(att, "rx-schedule"),
      }
    );

    if (
      att.prescripciones?.length > 0 ||
      att.recetas?.length > 0 ||
      att.tratamientoPaciente?.length > 0
    ) {
      cmds.push({
        id: "rx-text",
        group: "Recetas y documentos",
        icon: "pill",
        title: "Ver receta en texto rápido",
        subtitle: "Consulta sin PDF y copia simplificada",
        keywords: "receta rx farmacos medicamentos texto copiar simplificado",
        run: () => actions.openRxText(att),
      });
    }

    cmds.push(
      {
        id: "generate-document",
        group: "Recetas y documentos",
        icon: "fileText",
        title: "Generar documento",
        subtitle: "Orden externa · Receta externa · Informe médico",
        keywords: "documento generar orden externa receta externa informe medico firma timbre neutro tangata manu carta a4",
        run: () => actions.clinicalAction(att, "generate-document"),
      },
      {
        id: "lab",
        group: "Recetas y documentos",
        icon: "flask",
        title: "Orden de laboratorio (PDF)",
        subtitle: "Autocompletada · exámenes HHR",
        keywords: "lab examenes sangre orina",
        run: () => actions.clinicalAction(att, "lab"),
      },
      {
        id: "imaging",
        group: "Recetas y documentos",
        icon: "scan",
        title: "Orden de imágenes (PDF)",
        subtitle: "Solicitud · Contraste · Consentimiento",
        keywords: "imagenes rx tac eco resonancia",
        run: () => actions.clinicalAction(att, "imaging"),
      }
    );

    if (!att.isScheduledOnly && att.id > 0) {
      cmds.push({
        id: "print-current",
        group: "Recetas y documentos",
        icon: "printer",
        title: "Imprimir atención actual",
        subtitle: "Vista previa PDF / impresión",
        keywords: "imprimir pdf actual",
        run: () => actions.printOption(att, "current"),
      });
    }

    cmds.push(
      {
        id: "print-medical",
        group: "Recetas y documentos",
        icon: "printer",
        title: "Imprimir todas las atenciones médicas",
        subtitle: "Informe consolidado de consultas médicas",
        keywords: "imprimir medicas ficha",
        run: () => actions.printOption(att, "medical"),
      },
      {
        id: "print-full",
        group: "Recetas y documentos",
        icon: "printer",
        title: "Imprimir ficha clínica completa",
        subtitle: "Todas las atenciones del paciente",
        keywords: "imprimir completa ficha",
        run: () => actions.printOption(att, "full"),
      },
      {
        id: "print-record-pdf",
        group: "Recetas y documentos",
        icon: "printer",
        title: "Ficha completa en un PDF",
        subtitle: "Texto clínico y documentos oficiales unidos, con portada e índice",
        keywords: "imprimir exportar pdf unido ficha completa recetas laboratorio adjuntos",
        run: () => actions.printOption(att, "record-pdf"),
      }
    );
  }

  if (att && typeof actions.preparePreconsult === "function" && clinical.isPreconsultCandidate(att)) {
    cmds.push({
      id: "preconsult",
      group: "Consulta y resultados",
      icon: "edit",
      title: "Preparar preconsulta",
      subtitle: "Antecedentes y pendientes para tener a mano el día de la cita",
      keywords: "preconsulta molde preparar antecedentes pendientes agenda",
      run: () => actions.preparePreconsult?.(att),
    });
  }

  if (typeof actions.openClinicalTasks === "function") {
    cmds.push({
      id: "clinical-tasks",
      group: "Navegación y panel",
      icon: "clipboard",
      title: att ? "Pendientes clínicos (agregar para este paciente)" : "Pendientes clínicos",
      subtitle: "Lista cifrada E2EE sincronizada con tu cuenta Firebase",
      keywords: "pendientes tareas recordar biopsia tac exalab syslab seguimiento firebase cifrado",
      run: () => actions.openClinicalTasks?.(att || null),
    });
  }

  if (actions.openExalabSession) {
    cmds.push({
      id: "exalab-session",
      group: "Navegación y panel",
      icon: "flask",
      title: "Comprobar sesión de Exalab",
      keywords: "exalab ssmo claveunica sesion conexion laboratorio",
      run: actions.openExalabSession,
    });
  }

  if (state.mode === "patientHistory") {
    cmds.push(
      {
        id: "toggle-timeline",
        group: "Navegación y panel",
        icon: "list",
        title:
          state.patientHistoryView === "timeline"
            ? "Ver atenciones individuales"
            : "Abrir Cronología continua",
        subtitle: "Alternar vista longitudinal",
        keywords: "cronologia timeline historia",
        run: () => actions.toggleTimeline(),
      },
      {
        id: "back-mine",
        group: "Navegación y panel",
        icon: "arrowLeft",
        title: "Volver a mis atenciones",
        subtitle: "Salir del historial de este paciente",
        keywords: "volver mis atenciones lista",
        run: () => actions.backToMine(),
      }
    );
  }

  if (state.mode === "mine" && (openCount > 0 || state.openOnlyFilter)) {
    cmds.push({
      id: "toggle-open-only",
      group: "Navegación y panel",
      icon: "unlock",
      title: state.openOnlyFilter
        ? "Mostrar todas las atenciones (quitar filtro abiertas)"
        : `Revisar mis atenciones abiertas (${openCount})`,
      subtitle: "Filtro rápido de fichas sin cerrar al final del turno",
      keywords: "abiertas sin cerrar pendientes candado turno revisar",
      run: () => actions.toggleOpenOnly(),
    });
  }

  cmds.push(
    {
      id: "toggle-follow-patient",
      group: "Navegación y panel",
      icon: "link",
      title: state.followActivePatient
        ? "Pausar seguimiento automático del paciente en Eloísa"
        : "Seguir automáticamente al paciente activo en Eloísa",
      subtitle: state.followActivePatient
        ? "Activo · cambia solo al seleccionar paciente en Eloísa"
        : "Salta al instante al paciente que abras en Eloísa",
      keywords: "seguir sincronizar auto paciente activo eloisa",
      run: () => actions.toggleFollowPatient(),
    },
    {
      id: "focus-search",
      group: "Navegación y panel",
      icon: "search",
      title: "Buscar paciente, RUN, dx o fármaco",
      subtitle: "Enfoca el buscador superior (/)",
      keywords: "buscar run rut filtro",
      run: () => actions.focusSearch(),
    },
    {
      id: "toggle-privacy",
      group: "Navegación y panel",
      icon: state.privacyMode ? "eye" : "eyeOff",
      title: state.privacyMode
        ? "Desactivar modo privacidad"
        : "Activar modo privacidad (difuminar nombre y RUT)",
      subtitle: "Atajo Alt+P · revela al pasar el cursor",
      keywords: "privacidad ocultar difuminar blur nombre rut pantalla telemedicina",
      run: () => actions.togglePrivacyMode(),
    },
    ...(typeof actions.cycleTheme === "function"
      ? [
          {
            id: "cycle-theme",
            group: "Navegación y panel",
            icon: state.theme === "dark" ? "moon" : state.theme === "auto" ? "contrast" : "sun",
            title: `Tema visual: ${
              state.theme === "dark"
                ? "Oscuro"
                : state.theme === "auto"
                  ? "Automático"
                  : "Claro"
            } (cambiar)`,
            subtitle: "Alterna entre Claro, Oscuro clínico y Automático del sistema",
            keywords: "tema oscuro claro dark light automatico noche apariencia visual",
            run: () => actions.cycleTheme?.(),
          },
        ]
      : []),
    ...(typeof actions.toggleDensity === "function"
      ? [
          {
            id: "toggle-density",
            group: "Navegación y panel",
            icon: "arrowsVertical",
            title:
              state.density === "comfortable"
                ? "Cambiar a densidad Compacta"
                : "Cambiar a densidad Cómoda (texto más amplio)",
            subtitle:
              state.density === "comfortable"
                ? "Actual: Cómoda · más aire visual para monitor de box"
                : "Actual: Compacta · máxima densidad en pantallas pequeñas",
            keywords: "densidad comoda compacta letra fuente tamano lectura espaciado",
            run: () => actions.toggleDensity?.(),
          },
        ]
      : []),
    {
      id: "toggle-expand",
      group: "Navegación y panel",
      icon: state.readerExpanded ? "collapse" : "expand",
      title: state.readerExpanded ? "Volver a vista dividida" : "Ampliar visor clínico",
      subtitle: "Alternar lectura ampliada",
      keywords: "ampliar expandir lista dividida",
      run: () => actions.toggleExpand(),
    },
    {
      id: "toggle-filters",
      group: "Navegación y panel",
      icon: "filter",
      title: "Opciones de vista y filtros",
      subtitle: "Estado, especialidad, interconsultas",
      keywords: "filtros opciones estado especialidad ic",
      run: () => actions.toggleFilters(),
    },
    {
      id: "refresh",
      group: "Navegación y panel",
      icon: "refresh",
      title: "Actualizar desde Eloísa",
      subtitle: "Sincroniza atenciones recientes",
      keywords: "actualizar refrescar recargar",
      run: () => actions.refresh(),
    }
  );

  if (
    typeof actions.loadUpcoming === "function" &&
    state.mode === "mine" &&
    state.datePresetDays !== -1 &&
    !state.upcomingLoading
  ) {
    const more = state.upcomingThroughTs > 0;
    cmds.push({
      id: "load-upcoming",
      group: "Navegación y panel",
      icon: "calendar",
      title: more ? "Cargar dos semanas más de mi agenda" : "Cargar mi agenda de las próximas 2 semanas",
      subtitle: "Citas futuras sobre la lista (también con scroll hacia arriba)",
      keywords: "agenda proximos proximas citas futuras calendario semanas manana",
      run: () => actions.loadUpcoming?.(),
    });
  }

  if (typeof actions.openSettings === "function") {
    cmds.push({
      id: "settings-center",
      group: "Navegación y panel",
      icon: "settings",
      title: "Centro de Ajustes",
      subtitle: "Apariencia · Cuenta/Sync · IA · Puentes Mac mini · Firma · Atajos",
      keywords: "ajustes configuracion apariencia tema densidad cuenta firebase ia puentes firma timbre atajos",
      run: () => actions.openSettings?.(),
    });
  }

  if (typeof actions.exportDrugArsenal === "function") {
    cmds.push({
      id: "export-drug-arsenal",
      group: "Navegación y panel",
      icon: "download",
      title: "Descargar Arsenal Farmacológico (Excel .xlsx)",
      subtitle: "Catálogo activo de Eloísa con nombres sugeridos para ficha y paciente",
      keywords: "arsenal farmacos medicamentos vademecum excel xlsx descargar exportar abreviar",
      run: () => actions.exportDrugArsenal?.(),
    });
  }

  if (typeof actions.showHealthStatus === "function") {
    cmds.push({
      id: "health-status",
      group: "Navegación y panel",
      icon: "stethoscope",
      title: "Estado del panel (diagnóstico sin PHI)",
      subtitle: "Copia versión, conexión, bóveda cifrada y sync",
      keywords: "estado salud diagnostico version boveda sync revisar",
      run: () => actions.showHealthStatus?.(),
    });
  }

  return cmds;
}
