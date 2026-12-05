/**
 * ========================================================================
 * APLICACIÓN DE MONITOREO Y GESTIÓN DE ALARMAS - SIMATIC S7 Web API
 * ========================================================================
 * 
 * Este archivo gestiona:
 * 1. Autenticación automática o manual JSON-RPC 2.0 (Api.Login / Api.Logout).
 * 2. Renovación silenciosa de sesión si el token expira (Auto Re-login).
 * 3. Lectura eficiente de los 64 bits de estado de alarmas en el PLC.
 * 4. Lectura y almacenamiento en caché de los 64 textos de alarmas.
 * 5. Escritura en caliente de textos de alarma hacia el DB del PLC (Modo Servicio).
 * 6. Ciclo de polling automático configurable (1 segundo).
 * 7. Botón pulsador de reset de fallas (pulso momentáneo TRUE -> FALSE en Btn_Rst_Falla_Web).
 * 8. Relectura automática de textos: si una alarma activa no tiene descripción cargada
 *    (p.ej. el texto se escribió en el PLC después del login), se releen los textos.
 * 9. Lectura de AlarmTime (Array[1..64] de DTL): el PLC estampa la fecha y hora real de
 *    activación de cada alarma y la web la muestra en la columna "Fecha y hora".
 *    Si el DTL aún no pudo leerse, se usa como respaldo la hora local de detección.
 * 10. Tiempo restante para el próximo empuje del horno (3 enteros H/M/S del DB, solo
 *     lectura) mostrado junto al indicador de última lectura.
 * 11. Botón pulsador para FORZAR el empuje del vagón (pulso momentáneo en Btn_Empuje_Web,
 *     consumido por flanco en el PLC; acción crítica con confirmación previa).
 * 12. Estado seguro ante fallos de comunicación (AGENTS.md §4.4): tras 3 fallos de
 *     transporte consecutivos la UI pasa a "Sin comunicación con el PLC" (badge de
 *     alerta, banner propio, tabla oculta y controles críticos deshabilitados); el
 *     polling continúa y la recuperación es automática al volver la comunicación.
 */

// ========================================================================
// 1. PARÁMETROS CONFIGURABLES DEL PLC Y PROYECTO
// ========================================================================

// --- CREDENCIALES Y CONFIGURACIÓN DE INICIO AUTOMÁTICO ---
// Si AUTO_LOGIN es true, la página inicia sesión automáticamente al abrirse.
const AUTO_LOGIN        = true;
const DEFAULT_USER      = "User";
const DEFAULT_PASSWORD  = "User123456";

// Si la página se sirve desde el PLC, usamos automáticamente su propio host (/api/jsonrpc).
// Si se prueba en local o emulador, toma la IP por defecto 192.168.0.1.
const CPU_ENDPOINT = (window.location.protocol.startsWith("http")) 
    ? `${window.location.origin}/api/jsonrpc` 
    : "http://localhost:3001/api/jsonrpc";

// Nombre del Bloque de Datos (Data Block) donde residen las variables de alarmas en TIA Portal
const DB_NAME = '"DataFromWeb"';

// Nombres de las variables dentro del Data Block en TIA Portal:
// - VAR_ACTIVE_ALARMS: Array[1..64] of Bool        (estado activo de cada bit de alarma)
// - VAR_TEXT_ALARMS:   Array[1..64] of String[40]  (descripción textual de cada alarma)
// - VAR_TIME_ALARMS:   Array[1..64] of DTL         (fecha y hora REAL de activación de cada alarma,
//                                                   estampada por la lógica del PLC en el flanco de subida)
const VAR_ACTIVE_ALARMS = "AlarmBits";
const VAR_TEXT_ALARMS   = "AlarmString";
const VAR_TIME_ALARMS   = "AlarmTime";

// Bit de pulsador para el reset de fallas en el PLC (el operador lo dispara desde la web).
// La web lo escribe como pulso momentáneo: TRUE durante RESET_PULSE_MS y luego FALSE.
// El PLC debe consumirlo POR FLANCO (R_TRIG) para que un pulso = un solo reset.
const VAR_RESET_FAULT   = "Btn_Rst_Falla_Web";
const VAR_SILENCIO_ALARM = "Btn_Silencio_Alarm_Web";
const RESET_PULSE_MS    = 500;
let hayDatosValidos     = false; // true tras la primera lectura válida de AlarmBits

// --- EMPUJE DEL HORNO TÚNEL ---
// Tiempo restante para el próximo empuje del vagón: 3 enteros en el DB que el PLC
// decrementa cíclicamente. La web SOLO los lee (nunca los escribe).
const VAR_EMPUJE_HORAS     = "Empuje_Rest_Horas";
const VAR_EMPUJE_MINUTOS   = "Empuje_Rest_Minutos";
const VAR_EMPUJE_SEGUNDOS  = "Empuje_Rest_Segundos";

// Bit de pulsador para FORZAR el empuje desde la web (mismo patrón que el reset de
// fallas: pulso momentáneo TRUE -> FALSE consumido por flanco en el PLC). Se usa cuando
// el operador evalúa que el vagón ya tuvo suficiente tiempo de cocción y conviene
// adelantar el empuje (p.ej. tras una falla eléctrica que hizo perder el conteo).
const VAR_FORCE_PUSH = "Btn_Empuje_Web";

// Cooldown para no saturar la consola de logs cuando las variables del empuje aún
// no existen en el DB del PLC (la lectura se reintenta con cada ciclo de polling).
const COUNTDOWN_ERROR_LOG_COOLDOWN_MS = 15000;

// Estado seguro ante fallos de comunicación (AGENTS.md §4.4): tras este número de
// fallos de transporte CONSECUTIVOS (≈ segundos con el polling de 1 s), la interfaz
// pasa a estado de alerta "Sin comunicación con el PLC" y se deshabilitan los
// controles críticos para evitar comandos con datos obsoletos.
const COMMS_FAIL_THRESHOLD = 3;

// Auto-relectura de textos: si una alarma activa no tiene descripción cargada, se releen
// los textos del PLC. El cooldown evita convertir esto en una lectura cíclica constante
// cuando un slot legítimamente no tiene texto en el DB.
const TEXTS_RELOAD_COOLDOWN_MS = 15000;

// Auto-relectura de AlarmTime (DTL): si la lectura de fechas falla (p.ej. la variable aún
// no existe en el DB del PLC), se reintenta con este cooldown mientras haya alarmas
// activas sin fecha del PLC, usando la hora local como respaldo entre intentos.
const TIME_RELOAD_COOLDOWN_MS = 15000;

// Total de alarmas gestionadas por el sistema y su índice inicial en TIA Portal (1 para Array[1..64], 0 para Array[0..63])
const TOTAL_ALARMS = 64;
const ARRAY_START_INDEX = 1;

// Frecuencia de actualización automática en milisegundos
const POLLING_INTERVAL_MS = 1000;


// ========================================================================
// 2. VARIABLES DE ESTADO GLOBAL DE LA APLICACIÓN
// ========================================================================
let sessionToken = "";
let currentUser = "";
let requestCounter = 1;
let pollingTimer = null;
let isPollingActive = false;
let isAuthenticating = false;
let lastTextsReloadMs = 0;  // Marca de tiempo del último intento de relectura de textos (cooldown)
let lastCountdownErrorLogMs = 0; // Cooldown del log de error de lectura del empuje

// Pulsos de escritura en curso por variable (anti doble-tap: una entrada por bit pulsador)
const activePulses = {};

// Estado de comunicación con el PLC (detección de caídas y recuperación automática)
let consecutiveCommsFails = 0; // Fallos de transporte consecutivos del polling
let isCommsDown = false;       // true = estado de alerta "Sin comunicación" activo

// Caché en memoria de los 64 textos de alarma (descargados del PLC)
let alarmTexts = new Array(TOTAL_ALARMS).fill("");

// Caché de la fecha/hora REAL de activación (DTL del PLC convertido a Date).
// Se lee del arreglo AlarmTime cuando una alarma aparece como activa sin fecha en caché.
let alarmPlcTimes = new Array(TOTAL_ALARMS).fill(null);
let lastTimesReadErrorMs = 0; // Marca de tiempo del último error de lectura de AlarmTime (cooldown)

// Registro de timestamps y orden secuencial cuando una alarma pasa a estar activa
// (respaldo local si el DTL del PLC aún no pudo leerse)
let alarmActiveTimestamps = new Array(TOTAL_ALARMS).fill(null);
let alarmActivationOrder = new Array(TOTAL_ALARMS).fill(0);
let alarmSequence = 0;


// ========================================================================
// 3. INICIALIZACIÓN AUTOMÁTICA AL CARGAR LA PÁGINA
// ========================================================================
$(document).ready(function() {
    logDebug("Inicializando aplicación de alarmas...");

    // Precargar campos de usuario y contraseña en el formulario
    document.getElementById("username").value = DEFAULT_USER;
    document.getElementById("password").value = DEFAULT_PASSWORD;

    if (AUTO_LOGIN) {
        logDebug(`Inicio de sesión automático habilitado. Conectando como "${DEFAULT_USER}"...`);
        loginWithCredentials(DEFAULT_USER, DEFAULT_PASSWORD, true);
    } else {
        // Si no hay auto-login, mostrar directamente el formulario
        setDisconnectedUI();
    }
});


// ========================================================================
// 4. FUNCIÓN BASE: ENVÍO DE PETICIONES JSON-RPC 2.0 A LA S7 Web API
// ========================================================================
function sendJsonRpcRequest(method, params, onSuccess, onError) {
    let payload = {
        "jsonrpc": "2.0",
        "method": method,
        "params": params || {},
        "id": requestCounter++
    };

    let headers = {};
    if (sessionToken) {
        headers["X-Auth-Token"] = sessionToken;
    }

    logDebug(`[TX] ${method} (id=${payload.id})`);

    $.ajax({
        url: CPU_ENDPOINT,
        type: "POST",
        data: JSON.stringify(payload),
        headers: headers,
        contentType: "application/json",
        dataType: "json",
        timeout: 6000,
        success: function(response) {
            if (response.error) {
                logDebug(`[ERROR] ${method}: ${response.error.message} (Código ${response.error.code})`);
                // Sesión expirada reportada como error JSON-RPC (cuerpo HTTP 200):
                // mismo tratamiento que un HTTP 401.
                if (response.error.code === 401) {
                    manejarSesionExpirada(method, onError, "error JSON-RPC 401");
                    return;
                }
                if (onError) onError(response.error);
            } else {
                logDebug(`[RX OK] ${method}`);
                if (onSuccess) onSuccess(response.result);
            }
        },
        error: function(xhr, status, error) {
            logDebug(`[HTTP FAIL] ${method}: ${status} - ${error}`);

            // Si el token expiró (401 Unauthorized)
            if (xhr.status === 401) {
                manejarSesionExpirada(method, onError, "HTTP 401");
                return;
            }

            if (onError) onError({ code: xhr.status, message: error });
        }
    });
}


// ========================================================================
// 4.b ESTADO DE COMUNICACIÓN: FALLOS REPETIDOS -> ESTADO SEGURO (AGENTS.md §4.4)
// ========================================================================
// Solo cuentan los fallos de TRANSPORTE (PLC caído, red, timeout). Los errores
// JSON-RPC de variables (p.ej. AlarmTime aún sin crear en el DB) no significan
// pérdida de comunicación y no alteran este estado.
function registrarFallaComms(contexto) {
    consecutiveCommsFails++;
    if (isCommsDown) return; // Estado de alerta ya activo; el polling sigue buscando recuperación

    logDebug(`Fallo de comunicación con el PLC (${consecutiveCommsFails}/${COMMS_FAIL_THRESHOLD}): ${contexto}.`);
    if (consecutiveCommsFails >= COMMS_FAIL_THRESHOLD) {
        isCommsDown = true;
        setCommsDownUI();
    }
}

function registrarExitoComms() {
    consecutiveCommsFails = 0;
    if (isCommsDown) {
        isCommsDown = false;
        logDebug("Comunicación con el PLC restablecida.");
        // Reconexión automática: restaurar estado conectado sin exigir nuevo login
        // (el token siguió siendo válido; si el PLC reinició, el 401 ya disparó el re-login)
        if (sessionToken) {
            setConnectedUI(currentUser || DEFAULT_USER);
        }
    }
}

// Estado visual de alerta: badge rojo, banner de sin comunicación, sin tabla de
// alarmas (los datos en pantalla están obsoletos) y controles críticos deshabilitados.
// El polling NO se detiene: es el mecanismo que detecta la recuperación.
function setCommsDownUI() {
    document.getElementById("connStatus").className = "badge badge-danger";
    document.getElementById("connStatus").innerHTML = '<span class="status-dot dot-offline"></span>Sin comunicación con el PLC';

    document.getElementById("commsDownBanner").classList.remove("hidden");
    document.getElementById("loadingAlarmsBanner").classList.add("hidden");
    document.getElementById("noAlarmsBanner").classList.add("hidden");
    document.getElementById("tblActiveAlarms").classList.add("hidden");

    // Controles críticos fuera de servicio hasta que la comunicación se restablezca
    setPulseButtonState("btnResetFallas", true, "Sin comunicación con el PLC");
    setPulseButtonState("btnSilencioAlarm", true, "Sin comunicación con el PLC");
    setPulseButtonState("btnForzarEmpuje", true, "Sin comunicación con el PLC");
    renderEmpujeCountdown(null);
}


// ========================================================================
// 5. AUTENTICACIÓN: LOGIN (AUTOMÁTICO / MANUAL) Y LOGOUT
// ========================================================================
function loginWithCredentials(user, pass, isAutomatic = false) {
    if (isAuthenticating) return;
    isAuthenticating = true;

    setConnectingUI(user);

    sendJsonRpcRequest(
        "Api.Login",
        { "user": user, "password": pass },
        function(result) {
            isAuthenticating = false;
            sessionToken = result.token;
            currentUser = user;
            logDebug(`Login exitoso. Token recibido: ${sessionToken}`);

            // Actualizar interfaz a estado conectado
            setConnectedUI(user);

            // 1. Cargar textos de alarmas desde el PLC (una sola vez al conectar)
            loadAlarmTexts(false, function() {
                // 2. Iniciar lectura continua de estados (auto-refresco activo por defecto)
                readAlarmsStatus();
                readEmpujeCountdown();
                const chkAutoRefresh = document.getElementById("chkAutoRefresh");
                if (!chkAutoRefresh || chkAutoRefresh.checked) {
                    startPolling();
                }
            });
        },
        function(error) {
            isAuthenticating = false;
            logDebug(`Fallo de autenticación: ${error.message || "Error desconocido"}`);

            if (isAutomatic) {
                const esperaMs = 5000;
                document.getElementById("connectingBanner").className = "badge badge-danger";
                document.getElementById("connectingBanner").textContent =
                    `No se pudo iniciar sesión automáticamente. Reintentando en ${esperaMs / 1000} s...`;
                document.getElementById("connectingBanner").classList.remove("hidden");
                setDisconnectedUI();
                setTimeout(function() {
                    if (!sessionToken && !isAuthenticating) {
                        loginWithCredentials(DEFAULT_USER, DEFAULT_PASSWORD, true);
                    }
                }, esperaMs);
            } else {
                Notiflix.Notify.failure(`Fallo de inicio de sesión: ${error.message || "Verifique credenciales y permisos en TIA Portal"}`);
                setDisconnectedUI();
            }
        }
    );
}

// Llamada desde el botón manual "Iniciar Sesión"
function login() {
    let user = document.getElementById("username").value.trim();
    let pass = document.getElementById("password").value;

    if (!user || !pass) {
        Notiflix.Notify.warning("Por favor ingrese usuario y contraseña.");
        return;
    }

    loginWithCredentials(user, pass, false);
}

function logout() {
    stopPolling();

    if (sessionToken) {
        sendJsonRpcRequest("Api.Logout", {}, function() {
            logDebug("Sesión cerrada exitosamente en el PLC.");
        });
    }

    setDisconnectedUI();
}


// Re-autenticación silenciosa tras un 401 en lecturas batch
// (mismo flujo que el auto-login de arranque; loginWithCredentials se autoprotege
// contra invocaciones simultáneas mediante la bandera isAuthenticating).
function performAutoLogin() {
    loginWithCredentials(DEFAULT_USER, DEFAULT_PASSWORD, true);
}

// Tratamiento común de sesión expirada, tanto para HTTP 401 como para un error
// JSON-RPC con código 401 (p.ej. un servidor intermedio que serializa el 401 en
// el cuerpo de una respuesta HTTP 200). La comunicación funciona (el servidor
// respondió): NO cuenta como fallo de transporte para el estado "Sin comunicación".
function manejarSesionExpirada(method, onError, detalle) {
    logDebug(`Aviso: Token de sesión expirado (${detalle}).`);
    sessionToken = "";

    // Re-autenticación silenciosa en segundo plano, salvo para Api.Logout:
    // si el usuario cerró sesión, la sesión NO debe resucitarse.
    if (method !== "Api.Logout") {
        if (AUTO_LOGIN && !isAuthenticating) {
            logDebug("Renovando sesión automáticamente con el PLC...");
            performAutoLogin();
        } else if (!isAuthenticating) {
            // Sin auto-login posible: avisar al operador y pasar a desconectado
            Notiflix.Notify.warning("La sesión con el PLC ha expirado o no es válida. Inicie sesión nuevamente.");
            setDisconnectedUI();
        }
        // Con un re-login ya en curso (isAuthenticating) no se alerta ni se
        // desconecta: el token nuevo estará disponible en unos instantes.
    }

    // SIEMPRE informar al llamador (esFallaComms=false): los pulsadores liberan
    // su bloqueo, re-habilitan su botón y los reintentos del release recuperan
    // el bit (encuentran el token nuevo cuando el re-login termina).
    if (onError) onError({ code: 401, message: "Sesión expirada; re-autenticando automáticamente" }, false);
}


// ========================================================================
// 6. LECTURA DE ARREGLOS DEL PLC (lectura por lote JSON-RPC 2.0 Batch)
// ========================================================================
// Lee un arreglo del PLC elemento por elemento en un único request batch.
// - Sin `indices`: lee los TOTAL_ALARMS elementos completos.
// - Con `indices` (array de índices internos base 0): lee solo esos elementos,
//   reduciendo la carga sobre la CPU (p.ej. solo las alarmas recién activadas).
// onSuccess recibe (values, internalIndices): values[i] corresponde a internalIndices[i]
// (internalIndices es null cuando se leyó el arreglo completo).
// onError recibe (error, esFallaComms): esFallaComms=true cuando el fallo es de
// TRANSPORTE (red/timeout/respuesta anómala) y false cuando es un error JSON-RPC de
// una variable (p.ej. aún no existe en el DB, con la comunicación funcionando).
function readArrayBatch(varName, onSuccess, onError, indices = null) {
    const internalIndices = (Array.isArray(indices) && indices.length > 0)
        ? indices
        : Array.from({ length: TOTAL_ALARMS }, (_, i) => i);
    const plcIndices = internalIndices.map(i => i + ARRAY_START_INDEX);

    const batchPayload = plcIndices.map((plcIdx, pos) => ({
        jsonrpc: "2.0",
        method: "PlcProgram.Read",
        params: {
            var: `${DB_NAME}.${varName}[${plcIdx}]`,
            mode: "simple"
        },
        id: pos + 1
    }));

    $.ajax({
        url: CPU_ENDPOINT,
        type: "POST",
        contentType: "application/json",
        headers: sessionToken ? { "X-Auth-Token": sessionToken } : {},
        data: JSON.stringify(batchPayload),
        timeout: 5000,
        success: function(responses) {
            if (!Array.isArray(responses)) {
                if (onError) onError({ message: "La respuesta batch no es un arreglo válido." }, true);
                return;
            }
            const values = new Array(plcIndices.length).fill(null);
            const receivedIds = new Set();
            for (const item of responses) {
                if (item && typeof item.id === "number" && item.id >= 1 && item.id <= plcIndices.length) {
                    if (item.error) {
                        // Sesión expirada reportada como error JSON-RPC (cuerpo HTTP 200):
                        // mismo tratamiento que un HTTP 401.
                        if (item.error.code === 401) {
                            manejarSesionExpirada("PlcProgram.Read", onError, "error JSON-RPC 401");
                            return;
                        }
                        if (onError) onError(item.error, false);
                        return;
                    }
                    values[item.id - 1] = item.result;
                    receivedIds.add(item.id);
                }
            }
            if (receivedIds.size !== plcIndices.length) {
                if (onError) onError({ message: `Respuesta batch incompleta (${receivedIds.size}/${plcIndices.length} elementos).` }, true);
                return;
            }
            if (onSuccess) onSuccess(values, Array.isArray(indices) && indices.length > 0 ? indices : null);
        },
        error: function(xhr, status, err) {
            if (xhr.status === 401) {
                // El servidor respondió: la comunicación funciona, el token no es válido
                manejarSesionExpirada("PlcProgram.Read", onError, "HTTP 401");
                return;
            }
            if (onError) onError({ message: `Error de red (${xhr.status || status}): ${err}` }, true);
        }
    });
}

function loadAlarmTexts(forceReloadUI = false, callbackDone = null) {
    logDebug("Leyendo textos de alarmas desde el PLC...");

    readArrayBatch(
        VAR_TEXT_ALARMS,
        function(result) {
            for (let i = 0; i < TOTAL_ALARMS; i++) {
                alarmTexts[i] = (result[i] !== undefined && result[i] !== null) ? String(result[i]).trim() : "";
            }
            logDebug(`Se cargaron ${result.length} textos de alarmas correctamente.`);
            if (callbackDone) callbackDone();
        },
        function(error) {
            logDebug(`No se pudieron leer los textos en bloque: ${error.message}. Puede que la variable aún no exista en el DB.`);
            if (callbackDone) callbackDone();
        }
    );
}


// ========================================================================
// 6.b FECHA Y HORA REAL DE ACTIVACIÓN (AlarmTime: Array[1..64] of DTL)
// ========================================================================
// La S7 Web API devuelve un DTL como objeto JSON:
//   { "YEAR": 2025, "MONTH": 5, "DAY": 17, "WEEKDAY": 7,
//     "HOUR": 14, "MINUTE": 30, "SECOND": 45, "NANOSECOND": 0 }
// parseDtl lo convierte a Date de forma defensiva (acepta claves en cualquier
// caso y, como respaldo, cadenas tipo ISO "YYYY-MM-DDTHH:MM:SS").
function parseDtl(value) {
    if (!value) return null;

    let dt = null;
    if (typeof value === "object") {
        const num = (...keys) => {
            const k = Object.keys(value).find(kk => keys.includes(kk.toLowerCase()));
            return k ? Number(value[k]) : NaN;
        };
        const y = num("year"), mo = num("month"), d = num("day");
        if (!isFinite(y) || !isFinite(mo) || !isFinite(d) || y <= 0 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
        const h = num("hour", "hours") || 0;
        const mi = num("minute", "minutes") || 0;
        const s = num("second", "seconds") || 0;
        const candidate = new Date(y, mo - 1, d, h, mi, s);
        if (candidate.getFullYear() !== y || candidate.getMonth() !== mo - 1 || candidate.getDate() !== d) return null;
        dt = candidate;
    } else if (typeof value === "string") {
        const m = value.match(/(\d{4})-(\d{2})-(\d{2})[T\- ](\d{2}):(\d{2}):(\d{2})/);
        if (m) {
            dt = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
        } else {
            const parsed = new Date(value);
            dt = isNaN(parsed.getTime()) ? null : parsed;
        }
    }

    // Valor inicial por defecto en TIA Portal (DTL#1970-01-01-00:00:00) = aún sin estampar
    if (dt && dt.getFullYear() === 1970 && dt.getMonth() === 0 && dt.getDate() === 1 &&
        dt.getHours() === 0 && dt.getMinutes() === 0 && dt.getSeconds() === 0) {
        return null;
    }
    return dt;
}

// Formato compacto para la columna "Fecha y hora": dd/mm/aa - HH:MM:SS (24 h)
function formatDtl(date) {
    if (!date) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${p(date.getDate())}/${p(date.getMonth() + 1)}/${String(date.getFullYear()).slice(2)}` +
           ` - ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

// Lectura alternativa por subcampos elementales del DTL (.YEAR, .MONTH, .DAY,
// .HOUR, .MINUTE, .SECOND) para CPUs Siemens donde PlcProgram.Read no admite
// leer el struct DTL padre directamente.
function readAlarmTimeFields(targetIndices, callbackDone = null) {
    const indices = (Array.isArray(targetIndices) && targetIndices.length > 0)
        ? targetIndices
        : Array.from({ length: TOTAL_ALARMS }, (_, i) => i);
    const fields = ["YEAR", "MONTH", "DAY", "HOUR", "MINUTE", "SECOND"];
    const batchPayload = [];

    indices.forEach((internalIdx, pos) => {
        const plcIdx = internalIdx + ARRAY_START_INDEX;
        fields.forEach((field, fIdx) => {
            batchPayload.push({
                jsonrpc: "2.0",
                method: "PlcProgram.Read",
                params: {
                    var: `${DB_NAME}.${VAR_TIME_ALARMS}[${plcIdx}].${field}`,
                    mode: "simple"
                },
                id: pos * fields.length + fIdx + 1
            });
        });
    });

    $.ajax({
        url: CPU_ENDPOINT,
        type: "POST",
        contentType: "application/json",
        headers: sessionToken ? { "X-Auth-Token": sessionToken } : {},
        data: JSON.stringify(batchPayload),
        timeout: 6000,
        success: function(responses) {
            if (!Array.isArray(responses)) {
                lastTimesReadErrorMs = Date.now();
                logDebug("[DIAGNÓSTICO] Respuesta inválida al leer subcampos de AlarmTime.");
                if (callbackDone) callbackDone(false);
                return;
            }
            const dtlObjs = indices.map(() => ({}));
            for (const item of responses) {
                if (!item || typeof item.id !== "number") continue;
                if (item.error) {
                    if (item.error.code === 401) {
                        manejarSesionExpirada("PlcProgram.Read", null, "error JSON-RPC 401");
                    } else {
                        lastTimesReadErrorMs = Date.now();
                        logDebug(`[DIAGNÓSTICO] Error leyendo subcampo DTL de AlarmTime: ${item.error.message}`);
                    }
                    if (callbackDone) callbackDone(false);
                    return;
                }
                const zeroId = item.id - 1;
                const pos = Math.floor(zeroId / fields.length);
                const fIdx = zeroId % fields.length;
                if (dtlObjs[pos]) dtlObjs[pos][fields[fIdx]] = item.result;
            }

            let parsedCount = 0;
            for (let pos = 0; pos < indices.length; pos++) {
                const parsed = parseDtl(dtlObjs[pos]);
                alarmPlcTimes[indices[pos]] = parsed;
                if (parsed) parsedCount++;
            }
            if (parsedCount > 0) {
                logDebug(`Se leyeron ${parsedCount}/${indices.length} fechas (AlarmTime por subcampos DTL) correctamente.`);
            } else {
                lastTimesReadErrorMs = Date.now();
                logDebug("[DIAGNÓSTICO] Subcampos DTL de AlarmTime leídos pero sin fecha estampada (ej. 1970-01-01).");
            }
            if (callbackDone) callbackDone(parsedCount > 0);
        },
        error: function(xhr, status, err) {
            if (xhr.status === 401) {
                manejarSesionExpirada("PlcProgram.Read", null, "HTTP 401");
            } else {
                lastTimesReadErrorMs = Date.now();
                logDebug(`No se pudo leer subcampos de AlarmTime (${xhr.status || status}: ${err}).`);
            }
            if (callbackDone) callbackDone(false);
        }
    });
}

// Lee del PLC el DTL de activación de las alarmas indicadas (índices internos base 0,
// o el arreglo completo si no se especifican). Actualiza la caché alarmPlcTimes.
function loadAlarmTimes(indices, callbackDone = null) {
    const targetIndices = (Array.isArray(indices) && indices.length > 0) ? indices : null;
    logDebug(targetIndices
        ? `Leyendo AlarmTime (DTL) de ${targetIndices.length} alarma(s) recién activa(s)...`
        : "Leyendo el arreglo AlarmTime (DTL) completo del PLC...");

    readArrayBatch(
        VAR_TIME_ALARMS,
        function(values, internalIndices) {
            const targets = internalIndices || values.map((_, i) => i);
            let parsedCount = 0;
            let sampleInvalid = null;
            for (let pos = 0; pos < targets.length; pos++) {
                const parsed = parseDtl(values[pos]);
                alarmPlcTimes[targets[pos]] = parsed;
                if (parsed) {
                    parsedCount++;
                } else if (sampleInvalid === null) {
                    sampleInvalid = { index: targets[pos] + 1, raw: values[pos] };
                }
            }
            if (parsedCount > 0) {
                logDebug(`Se leyeron ${parsedCount}/${targets.length} fechas de activación (AlarmTime) correctamente.`);
                if (callbackDone) callbackDone(true);
            } else {
                logDebug(`[DIAGNÓSTICO] AlarmTime directo sin fecha válida (${sampleInvalid ? JSON.stringify(sampleInvalid.raw) : "vacío"}). Probando lectura por subcampos DTL...`);
                readAlarmTimeFields(targets, callbackDone);
            }
        },
        function(error, esFallaComms) {
            if (!esFallaComms) {
                logDebug(`Lectura directa de AlarmTime rechazó el tipo DTL (${error.message}). Leyendo subcampos .YEAR/.MONTH/.DAY/.HOUR/.MINUTE/.SECOND...`);
                readAlarmTimeFields(targetIndices, callbackDone);
                return;
            }
            lastTimesReadErrorMs = Date.now();
            logDebug(`No se pudo leer AlarmTime: ${error.message}. Se usará la hora local de detección como respaldo.`);
            if (callbackDone) callbackDone(false);
        },
        targetIndices
    );
}


// ========================================================================
// 7. LECTURA DE ESTADOS DE ALARMAS (Array[1..64] of Bool)
// ========================================================================
function readAlarmsStatus(onDone = null) {
    if (!sessionToken) {
        if (onDone) onDone();
        return;
    }

    readArrayBatch(
        VAR_ACTIVE_ALARMS,
        function(activeBits) {
            let now = new Date();
            let dateStr = now.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit", year: "2-digit" });
            let timeStr = `${dateStr} - ${now.toLocaleTimeString()}`;

            // Comunicación OK: resetea el contador de fallos y recupera el estado
            // conectado si la interfaz estaba en alerta (antes de renderizar datos frescos)
            registrarExitoComms();

            // Limpia la caché de fechas del PLC de las alarmas que pasaron a inactivas
            for (let i = 0; i < TOTAL_ALARMS; i++) {
                if (!activeBits[i]) alarmPlcTimes[i] = null;
            }

            // Auto-reparación de textos: si hay alarmas activas cuya descripción no llegó a
            // cargarse (p.ej. el texto se escribió en el PLC después del login de esta página),
            // releer los textos una vez y renderizar con datos frescos. El cooldown limita
            // los reintentos cuando un slot permanece sin texto en el DB.
            const activosSinTexto = activeBits.some((bit, i) => bit && !(alarmTexts[i] || "").trim());
            const cooldownTextosVencido = (Date.now() - lastTextsReloadMs) >= TEXTS_RELOAD_COOLDOWN_MS;

            // Fecha real de activación: leer AlarmTime (DTL) solo de las alarmas activas que
            // aún no tienen fecha en caché (recién activadas o primera lectura tras conectar).
            const activosSinFecha = [];
            for (let i = 0; i < TOTAL_ALARMS; i++) {
                if (activeBits[i] && !alarmPlcTimes[i]) activosSinFecha.push(i);
            }
            const cooldownTiempoVencido = (Date.now() - lastTimesReadErrorMs) >= TIME_RELOAD_COOLDOWN_MS;

            const renderNow = function() {
                hayDatosValidos = true;
                renderActiveAlarms(activeBits, timeStr);
                if (onDone) onDone();
            };

            if (activosSinTexto && cooldownTextosVencido) {
                lastTextsReloadMs = Date.now();
                logDebug("Hay alarmas activas sin descripción cargada. Releyendo textos del PLC...");
                loadAlarmTexts(false, function() {
                    if (activosSinFecha.length > 0 && cooldownTiempoVencido) {
                        loadAlarmTimes(activosSinFecha, renderNow);
                    } else {
                        renderNow();
                    }
                });
            } else if (activosSinFecha.length > 0 && cooldownTiempoVencido) {
                loadAlarmTimes(activosSinFecha, renderNow);
            } else {
                renderNow();
            }
        },
        function(error, esFallaComms) {
            if (esFallaComms) registrarFallaComms("lectura de estados de alarmas");
            if (!hayDatosValidos && !esFallaComms) {
                document.getElementById("loadingAlarmsBanner").classList.add("hidden");
                const badge = document.getElementById("alarmCountBadge");
                badge.className = "badge badge-warning";
                document.getElementById("alarmCountText").textContent = "Sin datos";
                const banner = document.getElementById("noAlarmsBanner");
                banner.className = "badge badge-warning";
                banner.textContent = "Sin datos de alarmas: no se pudo leer AlarmBits. Verifique la variable en el DB.";
                banner.classList.remove("hidden");
                document.getElementById("tblActiveAlarms").classList.add("hidden");
            }
            logDebug(`Error leyendo estados de alarmas: ${error.message}`);
            if (onDone) onDone();
        }
    );
}

function renderActiveAlarms(activeBits, timeStr) {
    let tbody = document.getElementById("tbodyActiveAlarms");
    tbody.innerHTML = "";

    let activeList = [];

    if (Array.isArray(activeBits)) {
        for (let i = 0; i < TOTAL_ALARMS; i++) {
            let isActive = Boolean(activeBits[i]);

            if (isActive) {
                if (!alarmActiveTimestamps[i]) {
                    alarmActiveTimestamps[i] = timeStr;
                    alarmActivationOrder[i] = ++alarmSequence;
                }

                const displayIdx = i + ARRAY_START_INDEX;
                let desc = alarmTexts[i] || `[Alarma sin descripción en Slot ${displayIdx}]`;

                // Fecha y hora REAL de activación estampada por el PLC (AlarmTime DTL).
                // Si el DTL aún no pudo leerse, se muestra la hora local de detección como respaldo.
                const plcTime = alarmPlcTimes[i];
                activeList.push({
                    displayIdx,
                    desc,
                    time: plcTime ? formatDtl(plcTime) : alarmActiveTimestamps[i],
                    plcMs: plcTime ? plcTime.getTime() : null,
                    order: alarmActivationOrder[i]
                });
            } else {
                alarmActiveTimestamps[i] = null;
                alarmActivationOrder[i] = 0;
            }
        }
    }

    // Ordenar de la más reciente a la más antigua: primero por la hora real del PLC
    // (AlarmTime); las que aún no tienen hora del PLC, por su orden de detección local.
    activeList.sort((a, b) => {
        if (a.plcMs !== null && b.plcMs !== null) return b.plcMs - a.plcMs;
        if (a.plcMs !== null) return -1;
        if (b.plcMs !== null) return 1;
        return b.order - a.order;
    });

    for (const item of activeList) {
        let row = document.createElement("tr");
        row.innerHTML = `
            <td><small>${escapeHtml(item.time)}</small></td>
            <td>${escapeHtml(item.desc)}</td>
        `;
        tbody.appendChild(row);
    }

    let activeCount = activeList.length;

    let badge = document.getElementById("alarmCountBadge");
    let countText = document.getElementById("alarmCountText");
    let loadingBanner = document.getElementById("loadingAlarmsBanner");
    let noAlarmsBanner = document.getElementById("noAlarmsBanner");
    let tbl = document.getElementById("tblActiveAlarms");

    if (loadingBanner) loadingBanner.classList.add("hidden");
    badge.title = "Alarmas activas";

    if (activeCount > 0) {
        badge.className = "badge badge-danger";
        countText.textContent = `${activeCount} Alarma(s) Activa(s)`;
        noAlarmsBanner.classList.add("hidden");
        tbl.classList.remove("hidden");
    } else {
        badge.className = "badge badge-success";
        countText.textContent = "0 Alarmas Activas";
        noAlarmsBanner.className = "badge badge-success";
        noAlarmsBanner.textContent = "Todo Normal: No hay ninguna alarma activa en el proceso.";
        noAlarmsBanner.classList.remove("hidden");
        tbl.classList.add("hidden");
    }
}


// ========================================================================
// 8. CONTROL DE POLLING CÍCLICO
// ========================================================================
let pollingInFlight = false;
function startPolling() {
    stopPolling();
    isPollingActive = true;
    pollingInFlight = false;
    pollingTimer = setInterval(function() {
        if (!sessionToken || pollingInFlight) return;
        pollingInFlight = true;
        let pending = 2;
        const onDone = function() {
            pending--;
            if (pending <= 0) pollingInFlight = false;
        };
        readAlarmsStatus(onDone);
        readEmpujeCountdown(onDone);
    }, POLLING_INTERVAL_MS);
}

function stopPolling() {
    if (pollingTimer) {
        clearInterval(pollingTimer);
        pollingTimer = null;
    }
    isPollingActive = false;
}

function toggleAutoRefresh(checked) {
    if (checked) {
        startPolling();
    } else {
        stopPolling();
    }
}


// ========================================================================
// 9. PULSADORES DE ESCRITURA AL PLC (pulso momentáneo TRUE -> FALSE)
// ========================================================================
// Escritura de un Bool en el DB del PLC (PlcProgram.Write, modo simple).
// Mecanismo compartido por todos los botones pulsadores (reset de fallas,
// forzar empuje). Cada bit se escribe como pulso de RESET_PULSE_MS y el PLC
// lo consume POR FLANCO (R_TRIG). Solo se ejecutan ante una acción explícita
// del operador (nunca escrituras cíclicas) y siempre con confirmación previa.
function writePlcBool(varName, value, onSuccess, onError) {
    sendJsonRpcRequest(
        "PlcProgram.Write",
        {
            var: `${DB_NAME}.${varName}`,
            mode: "simple",
            value: Boolean(value)
        },
        function(result) {
            if (onSuccess) onSuccess(result);
        },
        function(error) {
            if (onError) onError(error);
        }
    );
}

function setPulseButtonState(btnId, disabled, title) {
    const btn = document.getElementById(btnId);
    if (btn) {
        btn.disabled = disabled;
        btn.title = title;
    }
}

// Secuencia del pulsador: Write TRUE -> espera RESET_PULSE_MS -> Write FALSE.
function sendPlcPulse(varName, cfg) {
    if (activePulses[varName]) return;

    if (!sessionToken) {
        Notiflix.Notify.warning("No hay sesión activa con el PLC. Inicie sesión antes de enviar el pulso.");
        return;
    }

    const ejecutarPulso = function() {
        if (activePulses[varName]) return;
        activePulses[varName] = true;
        setPulseButtonState(cfg.btnId, true, cfg.activeTitle);
        logDebug(cfg.startLog);

        writePlcBool(varName, true, function() {
            logDebug(cfg.activatedLog);
            setTimeout(function() {
                releasePlcPulse(varName, cfg, 0);
            }, RESET_PULSE_MS);
        }, function(error) {
            const estadoDesconocido = !error || !error.code || error.code === 0 || error.code >= 500;
            if (estadoDesconocido) {
                logDebug(cfg.activateErrorLog + (error.message || error) + ". Estado del bit desconocido; enviando FALSE de seguridad...");
                releasePlcPulse(varName, cfg, 0);
                Notiflix.Report.warning("Pulso no confirmado",
                    "No se pudo confirmar la activación. Se envió FALSE de seguridad.\nReintente la acción.", "Cerrar");
                return;
            }
            activePulses[varName] = false;
            setPulseButtonState(cfg.btnId, false, cfg.idleTitle);
            logDebug(cfg.activateErrorLog + (error.message || error) + ". No se envió ningún pulso.");
            Notiflix.Report.failure("Error al enviar pulso", cfg.activateErrorAlert + "\n" + (error.message || "Error desconocido"), "Cerrar");
        });
    };

    if (cfg.confirmMsg) {
        Notiflix.Confirm.show(
            "Confirmar acción",
            cfg.confirmMsg,
            "Sí, ejecutar",
            "Cancelar",
            ejecutarPulso,
            function() {
                logDebug(cfg.cancelLog);
            }
        );
    } else {
        ejecutarPulso();
    }
}

// Devuelve el bit a FALSE. Es la parte crítica: nunca dejarlo pegado en TRUE,
// por eso se reintenta. El flanco en el PLC evita repeticiones si falla todo.
function releasePlcPulse(varName, cfg, attempt) {
    const MAX_ATTEMPTS = 3;

    writePlcBool(varName, false, function() {
        activePulses[varName] = false;
        setPulseButtonState(cfg.btnId, false, cfg.idleTitle);
        logDebug(cfg.releasedLog);

        // Refresco inmediato asociado al pulso (el siguiente polling llegaría hasta 1 s después)
        if (cfg.onReleased) cfg.onReleased();
    }, function(error) {
        if (attempt + 1 < MAX_ATTEMPTS) {
            logDebug(`[PULSO] Fallo al desactivar el bit (intento ${attempt + 1} de ${MAX_ATTEMPTS}). Reintentando...`);
            setTimeout(function() {
                releasePlcPulse(varName, cfg, attempt + 1);
            }, 400);
        } else {
            activePulses[varName] = false;
            setPulseButtonState(cfg.btnId, false, cfg.idleTitle);
            logDebug(cfg.releaseFailLog);
            Notiflix.Report.failure("Error crítico", cfg.releaseFailAlert, "Cerrar");
        }
    });
}

// --- Pulsador: RESET de fallas (Btn_Rst_Falla_Web) ---
function pulseResetFalla() {
    sendPlcPulse(VAR_RESET_FAULT, {
        btnId: "btnResetFallas",
        idleTitle: "Reset de fallas (pulso al PLC)",
        activeTitle: "Enviando pulso de reset...",
        confirmMsg: "¿Confirma el RESET de fallas en el PLC?",
        cancelLog: "Reset de fallas cancelado por el operador.",
        startLog: "[RESET] Pulso de reset de fallas: Btn_Rst_Falla_Web = TRUE...",
        activatedLog: `[RESET] Bit activado. Volviendo a FALSE en ${RESET_PULSE_MS} ms...`,
        activateErrorLog: "[RESET] ERROR al activar el bit: ",
        activateErrorAlert: "No se pudo enviar el pulso de reset al PLC.",
        releasedLog: "[RESET] Pulso completado (bit de vuelta a FALSE). El PLC procesa el reset por flanco.",
        releaseFailLog: "[RESET] ¡ATENCIÓN! No se pudo devolver Btn_Rst_Falla_Web a FALSE tras varios intentos. El flanco en el PLC evita resets repetidos; verifique el estado del bit en el DB.",
        releaseFailAlert: "El pulso se envió pero no se pudo confirmar la desactivación del bit.\nVerifique el estado de Btn_Rst_Falla_Web en el PLC.",
        onReleased: function() {
            if (sessionToken) readAlarmsStatus();
        }
    });
}

// --- Pulsador: SILENCIAR sirena de alarma (Btn_Silencio_Alarm_Web) ---
function pulseSilencioAlarm() {
    sendPlcPulse(VAR_SILENCIO_ALARM, {
        btnId: "btnSilencioAlarm",
        idleTitle: "Silenciar sirena de alarma (pulso al PLC)",
        activeTitle: "Silenciando sirena...",
        confirmMsg: null, // Acción rápida sin confirmación modal
        cancelLog: "Silencio de alarma cancelado.",
        startLog: "[SILENCIO] Pulso de silencio: Btn_Silencio_Alarm_Web = TRUE...",
        activatedLog: `[SILENCIO] Bit activado. Volviendo a FALSE en ${RESET_PULSE_MS} ms...`,
        activateErrorLog: "[SILENCIO] ERROR al activar el bit: ",
        activateErrorAlert: "No se pudo enviar el pulso de silencio al PLC.",
        releasedLog: "[SILENCIO] Pulso completado (bit de vuelta a FALSE).",
        releaseFailLog: "[SILENCIO] ¡ATENCIÓN! No se pudo devolver Btn_Silencio_Alarm_Web a FALSE tras varios intentos. Verifique el estado del bit en el DB.",
        releaseFailAlert: "El pulso se envió pero no se pudo confirmar la desactivación del bit.\nVerifique el estado de Btn_Silencio_Alarm_Web en el PLC."
    });
}

// --- Pulsador: FORZAR EMPUJE del vagón (Btn_Empuje_Web) ---
// El operador lo usa cuando evalúa que el vagón ya tuvo suficiente tiempo de
// cocción y conviene adelantar el empuje (p.ej. tras perder el conteo por una
// falla eléctrica). El PLC ejecuta el empuje al recibir el flanco de subida.
function pulseForzarEmpuje() {
    sendPlcPulse(VAR_FORCE_PUSH, {
        btnId: "btnForzarEmpuje",
        idleTitle: "Forzar empuje (pulso al PLC)",
        activeTitle: "Enviando pulso de empuje...",
        confirmMsg: "¿Confirma FORZAR EL EMPUJE del vagón en el PLC?",
        cancelLog: "Forzar empuje cancelado por el operador.",
        startLog: "[EMPUJE] Pulso de forzar empuje: Btn_Empuje_Web = TRUE...",
        activatedLog: `[EMPUJE] Bit activado. Volviendo a FALSE en ${RESET_PULSE_MS} ms...`,
        activateErrorLog: "[EMPUJE] ERROR al activar el bit: ",
        activateErrorAlert: "No se pudo enviar el pulso de empuje al PLC.",
        releasedLog: "[EMPUJE] Pulso completado (bit de vuelta a FALSE). El PLC ejecuta el empuje por flanco.",
        releaseFailLog: "[EMPUJE] ¡ATENCIÓN! No se pudo devolver Btn_Empuje_Web a FALSE tras varios intentos. El flanco en el PLC evita empujes repetidos; verifique el estado del bit en el DB.",
        releaseFailAlert: "El pulso se envió pero no se pudo confirmar la desactivación del bit.\nVerifique el estado de Btn_Empuje_Web en el PLC.",
        onReleased: function() {
            if (sessionToken) readEmpujeCountdown();
        }
    });
}


// ========================================================================
// 9.b TIEMPO RESTANTE PARA EL PRÓXIMO EMPUJE (3 enteros del DB: H/M/S)
// ========================================================================
// Lectura por lote (batch) de los 3 enteros que el PLC decrementa cíclicamente.
// La web SOLO los lee: el ajuste del tiempo de empuje se hace desde la pantalla
// del PLC, no desde aquí.
function readEmpujeCountdown(onDone = null) {
    if (!sessionToken) {
        if (onDone) try { onDone(); } catch (e) {}
        return;
    }

    const countdownVars = [VAR_EMPUJE_HORAS, VAR_EMPUJE_MINUTOS, VAR_EMPUJE_SEGUNDOS];
    const batchPayload = countdownVars.map((varName, i) => ({
        jsonrpc: "2.0",
        method: "PlcProgram.Read",
        params: {
            var: `${DB_NAME}.${varName}`,
            mode: "simple"
        },
        id: i + 1
    }));

    $.ajax({
        url: CPU_ENDPOINT,
        type: "POST",
        contentType: "application/json",
        headers: sessionToken ? { "X-Auth-Token": sessionToken } : {},
        data: JSON.stringify(batchPayload),
        timeout: 5000,
        success: function(responses) {
            // Respuesta anómala del transporte (no-array o longitud incorrecta):
            // la comunicación no está respondiendo como se espera
            if (!Array.isArray(responses) || responses.length !== countdownVars.length) {
                registrarFallaComms("lectura del tiempo de empuje (respuesta anómala)");
                countdownUnavailable();
                return;
            }
            const values = new Array(countdownVars.length).fill(null);
            const receivedIds = new Set();
            for (const item of responses) {
                // Error JSON-RPC de una variable (p.ej. aún no existe en el DB):
                // la comunicación funciona, no cuenta como fallo de transporte
                if (!item || item.error) {
                    // Sesión expirada reportada como error JSON-RPC (cuerpo HTTP 200):
                    // mismo tratamiento que un HTTP 401.
                    if (item && item.error && item.error.code === 401) {
                        manejarSesionExpirada("PlcProgram.Read", null, "error JSON-RPC 401");
                        countdownUnavailable({ message: "Sesión expirada" });
                        return;
                    }
                    countdownUnavailable(item && item.error);
                    return;
                }
                if (typeof item.id !== "number" || item.id < 1 || item.id > countdownVars.length) {
                    registrarFallaComms("lectura del tiempo de empuje (id inválido en respuesta)");
                    countdownUnavailable();
                    return;
                }
                // Validación estricta ANTES de convertir: el PLC debe devolver un
                // número entero (Int en modo "simple"). Number(null), Number("") y
                // Number(false) dan 0 e inducirían a mostrar "00:00:00" (empuje
                // inminente falso) ante una variable vacía o mal tipada en el DB.
                const v = item.result;
                if (typeof v !== "number" || !Number.isInteger(v)) {
                    countdownUnavailable({ message: "Valor no numérico en las variables del tiempo de empuje" });
                    return;
                }
                values[item.id - 1] = v;
                receivedIds.add(item.id);
            }
            if (receivedIds.size !== countdownVars.length) {
                registrarFallaComms("lectura del tiempo de empuje (respuesta incompleta)");
                countdownUnavailable();
                return;
            }
            // Rangos válidos: horas 0-999, minutos y segundos 0-59.
            // Un valor absurdo (p.ej. 99:99:99) también es un DB mal configurado.
            const [h, m, s] = values;
            if (h < 0 || h > 999 || m < 0 || m > 59 || s < 0 || s > 59) {
                countdownUnavailable({ message: `Tiempo de empuje fuera de rango (${values.join(":")})` });
                return;
            }
            registrarExitoComms();
            renderEmpujeCountdown(h, m, s);
        },
        error: function(xhr, status, err) {
            if (xhr.status === 401) {
                // El servidor respondió: comunicación OK, token inválido
                manejarSesionExpirada("PlcProgram.Read", null, "HTTP 401");
                countdownUnavailable({ message: "Sesión expirada" });
                return;
            }
            registrarFallaComms("lectura del tiempo de empuje");
            countdownUnavailable({ message: `Error de red (${xhr.status || status}): ${err}` });
        },
        complete: function() {
            if (onDone) try { onDone(); } catch (e) {}
        }
    });
}

// Variables del empuje no disponibles (aún no creadas en el DB o error de red):
// indicador en "--:--:--" y log con cooldown para no saturar la consola.
function countdownUnavailable(error) {
    renderEmpujeCountdown(null);
    const now = Date.now();
    if (now - lastCountdownErrorLogMs >= COUNTDOWN_ERROR_LOG_COOLDOWN_MS) {
        lastCountdownErrorLogMs = now;
        logDebug(`No se pudo leer el tiempo restante de empuje${error && error.message ? ": " + error.message : ""}. Verifique las variables ${VAR_EMPUJE_HORAS}/${VAR_EMPUJE_MINUTOS}/${VAR_EMPUJE_SEGUNDOS} en el DB (se reintenta automáticamente).`);
    }
}

function renderEmpujeCountdown(horas, minutos, segundos) {
    const el = document.getElementById("lblEmpuje");
    if (!el) return;

    if (horas === null) {
        el.textContent = "--:--:--";
        return;
    }
    const p = (n) => String(n).padStart(2, "0");
    el.textContent = `${p(horas)}:${p(minutos)}:${p(segundos)}`;
}

// ========================================================================
// 10. ESTADOS VISUALES DE INTERFAZ (UI)
// ========================================================================
function setConnectingUI(user) {
    const safeUser = escapeHtml(user);
    const banner = document.getElementById("connectingBanner");
    banner.className = "badge badge-warning";
    banner.textContent = "Iniciando sesión con el PLC... Espere un momento.";
    banner.classList.remove("hidden");
    document.getElementById("connStatus").className = "badge badge-warning";
    document.getElementById("connStatus").innerHTML = `<span class="status-dot dot-connecting"></span>Conectando (${safeUser})...`;
}

function setConnectedUI(user) {
    const safeUser = escapeHtml(user);
    document.getElementById("connectingBanner").classList.add("hidden");
    document.getElementById("connStatus").className = "badge badge-success";
    document.getElementById("connStatus").innerHTML = `<span class="status-dot dot-online"></span>Conectado (${safeUser})`;

    // Restaurar el estado de comunicación y los controles críticos
    // (llamado tanto al iniciar sesión como al recuperarse de una desconexión)
    document.getElementById("commsDownBanner").classList.add("hidden");
    setPulseButtonState("btnResetFallas", false, "Reset de fallas (pulso al PLC)");
    setPulseButtonState("btnSilencioAlarm", false, "Silenciar sirena de alarma (pulso al PLC)");
    setPulseButtonState("btnForzarEmpuje", false, "Forzar empuje (pulso al PLC)");
    // Configurar sección de login/sesión
    document.getElementById("loginSection").classList.add("hidden");
    document.getElementById("detailsLogin").setAttribute("open", "true"); // Listo para cuando se abra con la tuerca
    document.getElementById("summaryLogin").innerHTML = `<small>Sesión activa: <strong>${safeUser}</strong> (clic para cambiar usuario o cerrar sesión)</small>`;
    document.getElementById("btnLogin").classList.add("hidden");
    document.getElementById("btnLogout").classList.remove("hidden");
    document.getElementById("username").disabled = true;
    document.getElementById("password").disabled = true;
    document.getElementById("tokenInfo").classList.remove("hidden");
    document.getElementById("lblActiveUser").textContent = user;
    document.getElementById("lblToken").textContent = sessionToken.substring(0, 16) + "...";

    // Mostrar panel principal
    document.getElementById("panelMain").classList.remove("hidden");
}

function setDisconnectedUI() {
    stopPolling();
    sessionToken = "";
    currentUser = "";
    // Reset de la máquina de estado de comunicación (desconexión manual del operador)
    consecutiveCommsFails = 0;
    isCommsDown = false;
    hayDatosValidos = false;
    document.getElementById("commsDownBanner").classList.add("hidden");
    document.getElementById("loadingAlarmsBanner").classList.remove("hidden");
    document.getElementById("noAlarmsBanner").classList.add("hidden");
    document.getElementById("tblActiveAlarms").classList.add("hidden");
    document.getElementById("alarmCountBadge").className = "badge badge-muted";
    document.getElementById("alarmCountText").textContent = "Cargando...";
    document.getElementById("connStatus").className = "badge badge-muted";
    document.getElementById("connStatus").innerHTML = '<span class="status-dot dot-offline"></span>Desconectado';
    document.getElementById("loginSection").classList.remove("hidden");
    document.getElementById("detailsLogin").setAttribute("open", "true"); // Abrir para que el usuario pueda escribir
    document.getElementById("summaryLogin").innerHTML = `<strong>Acceso y Credenciales del Controlador</strong>`;
    document.getElementById("btnLogin").classList.remove("hidden");
    document.getElementById("btnLogout").classList.add("hidden");
    document.getElementById("username").disabled = false;
    document.getElementById("password").disabled = false;
    document.getElementById("tokenInfo").classList.add("hidden");
    document.getElementById("panelMain").classList.add("hidden");
    renderEmpujeCountdown(null); // Sin PLC no hay tiempo de empuje válido
}

function toggleSettings() {
    const sec = document.getElementById("loginSection");
    sec.classList.toggle("hidden");
    if (!sec.classList.contains("hidden")) {
        document.getElementById("detailsLogin").setAttribute("open", "true");
    }
}

function logDebug(msg) {
    let consoleEl = document.getElementById("logConsole");
    if (consoleEl) {
        let time = new Date().toLocaleTimeString();
        consoleEl.textContent = `[${time}] ${msg}\n` + consoleEl.textContent;
    }
    console.log(`[S7 Web API] ${msg}`);
}

function clearLog() {
    let consoleEl = document.getElementById("logConsole");
    if (consoleEl) {
        consoleEl.textContent = "";
    }
}

function escapeHtml(text) {
    if (!text) return "";
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}
