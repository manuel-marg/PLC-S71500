const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');

const path = require('path');
const app = express();
// Serve static files from the public folder
app.use(express.static(path.join(__dirname, 'public')));
// Serve WebPage/Alarms at /alarms for easy browser testing
app.use('/alarms', express.static(path.join(__dirname, '..', 'WebPage', 'Alarms')));
const PORT = process.env.PORT || 3001;

app.use(cors()); // allow any origin for easy testing
app.use(bodyParser.json());

// ---------- In‑memory simulated PLC state ----------
const TOTAL_ALARMS = 64;
let dbName = 'DataFromWeb';
let varActive = 'AlarmBits';
let varText = 'AlarmString';
let varTime = 'AlarmTime';
let varResetFalla = 'Btn_Rst_Falla_Web';
let varEmpujeHoras = 'Empuje_Rest_Horas';
let varEmpujeMinutos = 'Empuje_Rest_Minutos';
let varEmpujeSegundos = 'Empuje_Rest_Segundos';
let varEmpujeBit = 'Btn_Empuje_Web';

let activeBits = new Array(TOTAL_ALARMS).fill(false); // Boolean state of each alarm
let alarmTexts = new Array(TOTAL_ALARMS).fill('');    // Text description of each alarm
let alarmTimes = new Array(TOTAL_ALARMS).fill(null);  // Fecha/hora de activación de cada alarma (objeto DTL)
let resetFallaBit = false;                            // Bit del pulsador de reset de fallas (escrito por la web)
let empujeBit = false;                                // Bit del pulsador para forzar el empuje (escrito por la web)

// --- Empuje del horno túnel (solo lectura desde la web) ---
// Tiempo restante para el próximo empuje, decrementado por el "PLC" cada segundo.
const CICLO_EMPUJE_S = 10 * 60;              // Período del empuje cíclico simulado: 10 minutos
let empujeRestanteS = CICLO_EMPUJE_S;        // Segundos restantes

const activeTokens = new Set(); // support multiple concurrent sessions (e.g. manager + alarms page)

// ---------- Helpers de DTL y de estado de alarmas ----------
// Genera un DTL con la hora local actual, con la misma estructura que devuelve la
// S7 Web API al leer una variable de tipo DTL con PlcProgram.Read.
function nowDtl() {
    const d = new Date();
    return {
        YEAR: d.getFullYear(),
        MONTH: d.getMonth() + 1,
        DAY: d.getDate(),
        WEEKDAY: d.getDay() + 1,      // DTL: 1 = domingo ... 7 = sábado
        HOUR: d.getHours(),
        MINUTE: d.getMinutes(),
        SECOND: d.getSeconds(),
        NANOSECOND: d.getMilliseconds() * 1e6
    };
}

// Escritura centralizada de un bit de alarma (índice interno base 0).
// Simula la lógica del PLC real: en el flanco de subida de la alarma se estampa
// la fecha/hora actual en AlarmTime[i] (DTL). Al desactivarse, el DTL se conserva
// hasta la próxima activación.
function setAlarmBit(idx, value) {
    const prev = activeBits[idx];
    activeBits[idx] = Boolean(value);
    if (activeBits[idx] && !prev) {
        alarmTimes[idx] = nowDtl();
        console.log(`[SIM] Alarma ${idx + 1} activada -> AlarmTime[${idx + 1}] estampado`);
    }
}

// Convierte un índice de elemento JSON-RPC (base 1, como direcciona la CPU real,
// p.ej. "DataFromWeb".AlarmBits[5] para Array[1..64]) a índice interno base 0.
function toInternalIndex(plcIndex) {
    if (!Number.isInteger(plcIndex) || plcIndex < 1 || plcIndex > TOTAL_ALARMS) {
        throw new Error(`Índice fuera de rango para el arreglo (se espera [1..${TOTAL_ALARMS}], recibido ${plcIndex})`);
    }
    return plcIndex - 1;
}

// ---------- Empuje del horno ----------
// Ejecuta el empuje (forzado o cíclico) y reinicia el contador al período completo.
function ejecutarEmpuje(motivo) {
    empujeRestanteS = CICLO_EMPUJE_S;
    console.log(`[SIM] ¡EMPUJE EJECUTADO! (${motivo}) El vagón avanza una posición -> ciclo reiniciado a ${fmtSegundos(CICLO_EMPUJE_S)}`);
}

function fmtSegundos(totalS) {
    const p = n => String(n).padStart(2, '0');
    return `${p(Math.floor(totalS / 3600))}:${p(Math.floor((totalS % 3600) / 60))}:${p(totalS % 60)}`;
}

// Temporizador cíclico del empuje: decrementa 1 s por segundo, como el temporizador
// del PLC. Al llegar a cero, el horno empuja y el ciclo se reinicia.
setInterval(() => {
    if (empujeRestanteS > 0) {
        empujeRestanteS--;
        if (empujeRestanteS === 0) {
            ejecutarEmpuje('empuje cíclico');
        }
    }
}, 1000);

// Pre-populate some example alarms on startup
setAlarmBit(0, true);
alarmTexts[0] = 'Temperatura alta en Bomba 1';
alarmTexts[2] = 'Falla de comunicación Variador 2';
setAlarmBit(5, true);
alarmTexts[5] = 'Presión baja en Válvula 3';
setAlarmBit(12, true);
alarmTexts[12] = 'Nivel bajo en Tanque 2';

// Helper to extract the variable name from the JSON‑RPC "var" field
function parseVar(varPath) {
    if (!varPath || typeof varPath !== 'string') return null;
    const escapedDb = dbName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`"?${escapedDb}"?\\.(\\w+)(?:\\[(\\d+)\\])?`);
    const match = varPath.match(regex);
    if (!match) return null;
    return { name: match[1], index: match[2] !== undefined ? Number(match[2]) : null };
}

// ---------- JSON‑RPC endpoint (supports single & batch requests) ----------
function handleSingleRpc(req, body) {
    const id = body.id !== undefined ? body.id : null;
    const method = body.method;
    const params = body.params || {};
    const reply = { jsonrpc: '2.0', id };

    if (method !== 'Api.Login' && method !== 'Api.Logout') {
        const tokenHeader = req.headers['x-auth-token'];
        if (!tokenHeader || !activeTokens.has(tokenHeader)) {
            reply.error = { code: 401, message: 'Invalid or missing X-Auth-Token' };
            return reply;
        }
    }

    try {
        switch (method) {
            case 'Api.Login': {
                const user = params.user || 'User';
                const newToken = uuidv4();
                activeTokens.add(newToken);
                reply.result = { token: newToken, user };
                break;
            }

            case 'Api.Logout': {
                const tokenHeader = req.headers['x-auth-token'];
                if (tokenHeader) activeTokens.delete(tokenHeader);
                reply.result = { success: true };
                break;
            }

            case 'PlcProgram.Read': {
                const varInfo = parseVar(params.var);
                if (!varInfo) throw new Error('Variable not recognized');
                if (varInfo.name === varActive) {
                    if (varInfo.index !== null) {
                        reply.result = activeBits[toInternalIndex(varInfo.index)];
                    } else {
                        reply.result = activeBits;
                    }
                } else if (varInfo.name === varText) {
                    if (varInfo.index !== null) {
                        reply.result = alarmTexts[toInternalIndex(varInfo.index)];
                    } else {
                        reply.result = alarmTexts;
                    }
                } else if (varInfo.name === varTime) {
                    if (varInfo.index !== null) {
                        reply.result = alarmTimes[toInternalIndex(varInfo.index)];
                    } else {
                        reply.result = alarmTimes;
                    }
                } else if (varInfo.name === varResetFalla) {
                    if (varInfo.index !== null) throw new Error('Btn_Rst_Falla_Web es un Bool escalar (sin índice)');
                    reply.result = resetFallaBit;
                } else if (varInfo.name === varEmpujeHoras) {
                    if (varInfo.index !== null) throw new Error(`${varEmpujeHoras} es un entero escalar (sin índice)`);
                    reply.result = empujeOverrides[0] !== undefined ? empujeOverrides[0] : Math.floor(empujeRestanteS / 3600);
                } else if (varInfo.name === varEmpujeMinutos) {
                    if (varInfo.index !== null) throw new Error(`${varEmpujeMinutos} es un entero escalar (sin índice)`);
                    reply.result = empujeOverrides[1] !== undefined ? empujeOverrides[1] : Math.floor((empujeRestanteS % 3600) / 60);
                } else if (varInfo.name === varEmpujeSegundos) {
                    if (varInfo.index !== null) throw new Error(`${varEmpujeSegundos} es un entero escalar (sin índice)`);
                    reply.result = empujeOverrides[2] !== undefined ? empujeOverrides[2] : empujeRestanteS % 60;
                } else if (varInfo.name === varEmpujeBit) {
                    if (varInfo.index !== null) throw new Error('Btn_Empuje_Web es un Bool escalar (sin índice)');
                    reply.result = empujeBit;
                } else {
                    throw new Error('Variable not supported in simulator');
                }
                break;
            }

            case 'PlcProgram.Write': {
                const varInfo = parseVar(params.var);
                if (!varInfo) throw new Error('Variable not recognized');
                if (varInfo.name === varText && varInfo.index !== null) {
                    alarmTexts[toInternalIndex(varInfo.index)] = String(params.value);
                    reply.result = { success: true };
                } else if (varInfo.name === varActive && varInfo.index !== null) {
                    setAlarmBit(toInternalIndex(varInfo.index), params.value);
                    reply.result = { success: true };
                } else if (varInfo.name === varEmpujeBit && varInfo.index === null) {
                    const newValue = Boolean(params.value);
                    if (newValue && !empujeBit) {
                        // Flanco de subida: el PLC adelanta el empuje del vagón
                        ejecutarEmpuje('empuje forzado desde la web');
                    }
                    empujeBit = newValue;
                    console.log(`[SIM] Btn_Empuje_Web = ${newValue}`);
                    reply.result = { success: true };
                } else if (varInfo.name === varResetFalla && varInfo.index === null) {
                    const newValue = Boolean(params.value);
                    if (newValue && !resetFallaBit) {
                        // Flanco de subida: simula la lógica del PLC que resetea las fallas latcheadas
                        console.log('[SIM] Flanco de subida en Btn_Rst_Falla_Web -> reset de fallas simuladas');
                        for (let i = 0; i < TOTAL_ALARMS; i++) activeBits[i] = false;
                    }
                    resetFallaBit = newValue;
                    console.log(`[SIM] Btn_Rst_Falla_Web = ${newValue}`);
                    reply.result = { success: true };
                } else {
                    throw new Error('Write operation not supported for this variable');
                }
                break;
            }

            default:
                reply.error = { code: -32601, message: 'Method not found' };
        }
    } catch (e) {
        reply.error = { code: -32602, message: e.message };
    }

    return reply;
}

// ---------- Inyección de fallas para probar el manejo de 401 en la web ----------
// /debug/fail401?count=N -> las próximas N peticiones JSON-RPC responden HTTP 401
// (simula la expiración del token en medio de una secuencia, p.ej. un pulso)
let fail401Remaining = 0;
app.get('/debug/fail401', (req, res) => {
    const n = Math.max(1, Math.min(100, Number(req.query.count) || 1));
    fail401Remaining = n;
    res.send(`Las próximas ${n} petición(es) JSON-RPC responderán HTTP 401`);
});

app.post('/api/jsonrpc', (req, res) => {
    if (fail401Remaining > 0) {
        fail401Remaining--;
        return res.status(401).json({
            jsonrpc: '2.0',
            id: null,
            error: { code: 401, message: 'Invalid or missing X-Auth-Token (falla inyectada de prueba)' }
        });
    }
    if (Array.isArray(req.body)) {
        const replies = req.body.map(item => handleSingleRpc(req, item));
        // Igual que el PLC real: token inválido/ausente -> HTTP 401
        // (no un HTTP 200 con el error JSON-RPC dentro del cuerpo)
        if (replies.some(r => r && r.error && r.error.code === 401)) {
            return res.status(401).json(replies);
        }
        return res.json(replies);
    }
    const reply = handleSingleRpc(req, req.body || {});
    // Igual que el PLC real: token inválido/ausente -> HTTP 401
    if (reply && reply.error && reply.error.code === 401) {
        return res.status(401).json(reply);
    }
    return res.json(reply);
});

// ---------- Helper HTTP endpoints (optional) ----------
// Quick way to toggle a bit from a browser while testing
// (index interno base 0: 0..63; la estampa de AlarmTime ocurre en el flanco de subida)
app.get('/debug/setActive', (req, res) => {
    const idx = Number(req.query.index);
    const val = req.query.value === 'true';
    if (isNaN(idx) || idx < 0 || idx >= TOTAL_ALARMS) {
        return res.status(400).send('Invalid index');
    }
    setAlarmBit(idx, val);
    res.send(`Active bit ${idx} set to ${val}`);
});

app.get('/debug/setText', (req, res) => {
    const idx = Number(req.query.index);
    const txt = req.query.text || '';
    if (isNaN(idx) || idx < 0 || idx >= TOTAL_ALARMS) {
        return res.status(400).send('Invalid index');
    }
    alarmTexts[idx] = txt;
    res.send(`Text for alarm ${idx} updated`);
});

// Re-armar las alarmas de ejemplo tras un reset (para pruebas repetidas del pulsador).
// setAlarmBit estampa nueva hora de activación solo si el bit estaba apagado (flanco de subida).
app.get('/debug/armAlarms', (req, res) => {
    setAlarmBit(0, true);
    alarmTexts[0] = 'Temperatura alta en Bomba 1';
    setAlarmBit(5, true);
    alarmTexts[5] = 'Presión baja en Válvula 3';
    setAlarmBit(12, true);
    alarmTexts[12] = 'Nivel bajo en Tanque 2';
    res.send('Alarmas de ejemplo re-armadas (posiciones internas 0, 5 y 12 -> slots 1, 6 y 13 de la web)');
});

// Fijar el tiempo restante de empuje directamente (para pruebas rápidas del countdown)
app.get('/debug/setEmpuje', (req, res) => {
    const h = Number(req.query.h) || 0;
    const m = Number(req.query.m) || 0;
    const s = Number(req.query.s) || 0;
    if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) {
        return res.status(400).send('Valores fuera de rango (h 0-23, m/s 0-59)');
    }
    empujeRestanteS = h * 3600 + m * 60 + s;
    res.send(`Tiempo restante de empuje fijado a ${fmtSegundos(empujeRestanteS)}`);
});

// /debug/empujeInvalido?pos=0|1|2&raw=... -> inyecta un valor crudo en la lectura de
// Empuje_Rest_[Horas|Minutos|Segundos] para probar la validación estricta del countdown:
//   raw=null  -> result null      raw=false -> result false      raw=vacio -> result ""
//   raw=float -> result 1.5       raw=<n>   -> número (p.ej. 99, -5)   raw=<texto> -> string
// /debug/empujeInvalido?clear=1 -> limpia todas las inyecciones
let empujeOverrides = [undefined, undefined, undefined];
app.get('/debug/empujeInvalido', (req, res) => {
    if (req.query.clear) {
        empujeOverrides = [undefined, undefined, undefined];
        return res.send('Inyecciones de empuje limpiadas');
    }
    const pos = Number(req.query.pos);
    if (!Number.isInteger(pos) || pos < 0 || pos > 2) {
        return res.status(400).send('pos debe ser 0 (horas), 1 (minutos) o 2 (segundos)');
    }
    if (req.query.raw === undefined) {
        return res.status(400).send('Falta raw (null|false|vacio|float|<numero>|<texto>) o clear=1');
    }
    const raw = String(req.query.raw);
    let val;
    if (raw === 'null') val = null;
    else if (raw === 'false') val = false;
    else if (raw === 'vacio') val = '';
    else if (raw === 'float') val = 1.5;
    else if (raw !== '' && Number.isFinite(Number(raw))) val = Number(raw);
    else val = raw;
    empujeOverrides[pos] = val;
    res.send(`Empuje pos ${pos} devolverá ${JSON.stringify(val)} en las próximas lecturas (limpiar con ?clear=1)`);
});

// ---------- Simulator configuration endpoints ----------
app.get('/', (req, res) => {
    res.redirect('/manager.html');
});

app.get('/api/config', (req, res) => {
    res.json({
        dbName, varActive, varText, varTime, varResetFalla,
        varEmpujeHoras, varEmpujeMinutos, varEmpujeSegundos, varEmpujeBit
    });
});

app.post('/api/config', (req, res) => {
    const { dbName: newDb, varActive: newActive, varText: newText, varTime: newTime } = req.body || {};
    if (newDb && typeof newDb === 'string') dbName = newDb.trim();
    if (newActive && typeof newActive === 'string') varActive = newActive.trim();
    if (newText && typeof newText === 'string') varText = newText.trim();
    if (newTime && typeof newTime === 'string') varTime = newTime.trim();
    res.json({ success: true, dbName, varActive, varText, varTime });
});

app.listen(PORT, () => {
    console.log(`PLC‑simulator listening on http://localhost:${PORT}`);
    console.log('JSON‑RPC endpoint: http://localhost:' + PORT + '/api/jsonrpc');
});
