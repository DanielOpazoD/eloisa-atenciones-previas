# Cuenta y sincronización — configuración de Firebase (10 minutos, una sola vez)

La cuenta es **opcional**. Sirve para que tu configuración de «Atenciones Previas» te siga a
cualquier equipo. La extensión no trae ningún proyecto Firebase incluido: usas **uno tuyo**, y
todo se cifra en tu equipo antes de subir, con una frase que solo tú conoces.

## Qué se sincroniza (y qué no)

| Se sincroniza (cifrado) | No se sincroniza |
| :--- | :--- |
| Preferencias de vista (tema, densidad, rango, modo de lista, proporción del visor, seguir paciente) | Atenciones, fichas o listas de pacientes |
| Grupos de exámenes de la orden de laboratorio | El token de SYSLAB y la URL del puente |
| Indicaciones (prompts) y fuentes del Asistente IA | Las claves API en claro (solo viaja la bóveda ya cifrada con su PIN) |
| Bóveda de claves API IA (ya cifrada con tu PIN) | La caché local de atenciones cerradas |
| Firmas, timbres y datos del generador de documentos (subtítulo profesional, posición de firma/timbre, encabezado y tamaño de hoja preferidos) | Contraseña y frase de cifrado (nunca se guardan) |

## 1. Crear el proyecto

1. Entra a <https://console.firebase.google.com> con una cuenta Google **personal tuya** y pulsa **Crear un proyecto**.
2. Nombre sugerido: `atenciones-previas-` seguido de tus iniciales. Desactiva Google Analytics. El plan gratuito (Spark) alcanza de sobra.

## 2. Crear la base de datos en Santiago

1. Menú **Compilación → Firestore Database → Crear base de datos**.
2. Edición **Standard**, ID de base de datos **(default)**.
3. Ubicación: **`southamerica-west1 (Santiago)`**. No se puede cambiar después.
4. Elige **Iniciar en modo de producción** y crea.

## 3. Publicar las reglas de seguridad

1. En Firestore abre la pestaña **Reglas**.
2. Borra lo que haya, pega el contenido completo de [`firestore.rules`](../firestore.rules) de este repositorio y pulsa **Publicar**.

Estas reglas solo dejan leer y escribir a cada persona bajo su propia carpeta `users/<su uid>`; todo lo demás queda cerrado.

## 4. Activar el acceso con correo y contraseña

1. Menú **Compilación → Authentication → Comenzar**.
2. Pestaña **Método de acceso → Correo electrónico/contraseña → Habilitar** (deja apagado «Vínculo del correo electrónico») → **Guardar**.
3. Pestaña **Usuarios → Agregar usuario**: tu correo y una contraseña larga. Esta es la contraseña de la **cuenta**; no es la frase de cifrado.
4. Pestaña **Configuración → Acciones del usuario**: **desmarca «Habilitar la creación (registro)»** y guarda. Así nadie más puede crear usuarios en tu proyecto.

### 4 b. (Opcional) Acceso con Google

1. En **Authentication → Método de acceso → Agregar proveedor nuevo → Google**: habilítalo, elige el correo de asistencia y **Guardar**. No hay que crear credenciales OAuth: la extensión usa el controlador de acceso que Firebase ya publica en `https://<tu-proyecto>.firebaseapp.com/__/auth/handler`.
2. Con el registro cerrado (paso 4.4) solo entran cuentas de Google cuyo correo **ya tiene usuario** en el proyecto: usa el mismo correo del usuario del paso 4.3. La primera vez, Firebase une esa cuenta de Google al usuario existente (mismo identificador, la misma configuración cifrada); si el correo de ese usuario no estaba verificado, Firebase puede dejar Google como su único método de acceso.

## 5. Copiar la configuración web

1. Engranaje **⚙ → Configuración del proyecto → General → Tus apps → icono `</>` (Web)**.
2. Ponle un apodo (por ejemplo `extension`), **no** marques Firebase Hosting, y registra la app.
3. Copia el bloque que aparece:

```js
const firebaseConfig = {
  apiKey: "…",
  authDomain: "…",
  projectId: "…",
  …
};
```

La extensión solo usa `apiKey` y `projectId`. La `apiKey` de Firebase identifica al proyecto (no es una contraseña), pero **no la subas al repositorio**: se pega en la extensión y queda en ese equipo.

## 6. Conectar la extensión

1. En el panel: botón **⋯ (Más opciones) → Cuenta y sincronización**.
2. Pega el bloque `firebaseConfig` y pulsa **Guardar configuración**. Chrome pedirá permiso para tres direcciones de Google (`identitytoolkit`, `securetoken` y `firestore.googleapis.com`): acéptalo.
3. Escribe el correo y la contraseña del paso 4 y pulsa **Iniciar sesión**, o pulsa **Continuar con Google** si hiciste el paso 4 b: se abre una pestaña de Google; al elegir la cuenta, la pestaña se cierra sola y vuelves al panel. Cerrar esa pestaña cancela el intento.
   - Marca **Recordar en este equipo** solo en equipos personales. En un equipo compartido déjalo sin marcar: la sesión termina al cerrar el navegador y la frase se pide cada vez que abres el panel.
4. La primera vez te pedirá **elegir la frase de cifrado** (mínimo 8 caracteres; mejor varias palabras). Anótala en un lugar seguro: **no se guarda en ninguna parte y no se puede recuperar**.
5. Listo: el equipo sube su configuración actual.

## 7. En cada equipo adicional

Repite el paso 6 con el mismo `firebaseConfig`, el mismo correo/contraseña y **la misma frase**. Al conectarse por primera vez, ese equipo **recibe** la configuración de la cuenta (no la pisa con la suya).

## Cómo se comporta

- **Primero lo local.** El panel siempre trabaja con la copia del equipo. Si Firebase no responde, sigues atendiendo igual y se reintenta solo (al abrir el panel, cuando cambias algo y cada pocos minutos).
- **Si cambias lo mismo en dos equipos**, queda el cambio más reciente y el panel avisa.
- **Firmas y timbres** se guardan por profesional de Eloísa: se sincronizan cuando hay una sesión de Eloísa abierta.
- **Equipos compartidos y aislamiento por clínico (`v6.12.0`):** tu cuenta desbloqueada queda ligada a tu sesión de Eloísa (`nodeId:fnpId`). Si cierras sesión en Eloísa o inicia otro profesional en el mismo box, el panel bloquea tu cuenta en memoria al instante (y cierra la sesión si no marcaste *Recordar en este equipo*) para que firmas y moldes jamás se crucen entre profesionales.
- **Cerrar sesión** (en el mismo diálogo) borra de ese equipo la sesión y la llave de cifrado; tu configuración local queda intacta.

## Moldes de preconsulta: dato clínico cifrado (local por defecto, nube opcional)

Desde `v6.9.0` los **moldes de preconsulta** (antecedentes y pendientes que preparas antes de una cita) se guardan cifrados con la llave de tu cuenta. Desde `v6.12.0` los moldes se guardan **solo en este equipo por defecto** y **no se suben a Firebase** hasta que actives explícitamente la casilla **Sincronizar moldes de preconsulta cifrados en Firebase** dentro de **Cuenta y sincronización** (colección `users/<tu uid>/drafts`). Cuando la activas, solo viaja texto cifrado con tu frase y un identificador opaco.

Cada molde se borra solo cuando la atención de esa cita queda completada y, como resguardo, 7 días después de la fecha de la cita.

> ⚠️ **Antes de activar la sincronización en la nube con pacientes reales**, confirma con tu institución si guardar texto clínico cifrado fuera del equipo y de la red del hospital requiere autorización. Con la casilla desactivada (estado por defecto), nada clínico sale del equipo hacia Firebase.

## Si olvidas la frase de cifrado

No hay recuperación. En la consola de Firebase abre **Firestore → Datos**, borra las colecciones `users/<tu uid>/sync` y `users/<tu uid>/drafts` completas y vuelve a desbloquear desde el equipo que tenga tu configuración al día: te pedirá elegir una frase nueva y volverá a subir todo. Para **cambiar** la frase se sigue el mismo procedimiento.

## Qué ve Firebase

Solo documentos con un texto cifrado (`payload`, AES-256-GCM con llave derivada de tu frase por PBKDF2-SHA256), la fecha de actualización y, en `account-meta`, la sal pública y un valor de comprobación de la frase. El correo de la cuenta lo conoce Firebase Authentication. Ni la frase ni la llave salen del equipo.
