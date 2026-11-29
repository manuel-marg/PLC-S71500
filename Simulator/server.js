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
let varResetFalla = 'Btn_Rst_Falla_Web';

let activeBits = new Array(TOTAL_ALARMS).fill(false); // Boolean state of each alarm
let alarmTexts = new Array(TOTAL_ALARMS).fill('');    // Text description of each alarm
let resetFallaBit = false;                            // Bit del pulsador de reset de fallas (escrito por la web)
const activeTokens = new Set(); // support multiple concurrent sessions (e.g. manager + alarms page)

// Pre-populate some example alarms on startup
activeBits[0] = true;
alarmTexts[0] = 'Temperatura alta en Bomba 1';
activeBits[2] = false;
alarmTexts[2] = 'Falla de comunicación Variador 2';
activeBits[5] = true;
alarmTexts[5] = 'Presión baja en Válvula 3';
activeBits[12] = true;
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
                        const idx = varInfo.index >= 1 ? varInfo.index - 1 : varInfo.index;
                        if (idx < 0 || idx >= TOTAL_ALARMS) throw new Error('Index out of bounds');
                        reply.result = activeBits[idx];
                    } else {
                        reply.result = activeBits;
                    }
                } else if (varInfo.name === varText) {
                    if (varInfo.index !== null) {
                        const idx = varInfo.index >= 1 ? varInfo.index - 1 : varInfo.index;
                        if (idx < 0 || idx >= TOTAL_ALARMS) throw new Error('Index out of bounds');
                        reply.result = alarmTexts[idx];
                    } else {
                        reply.result = alarmTexts;
                    }
                } else if (varInfo.name === varResetFalla) {
                    if (varInfo.index !== null) throw new Error('Btn_Rst_Falla_Web es un Bool escalar (sin índice)');
                    reply.result = resetFallaBit;
                } else {
                    throw new Error('Variable not supported in simulator');
                }
                break;
            }

            case 'PlcProgram.Write': {
                const varInfo = parseVar(params.var);
                if (!varInfo) throw new Error('Variable not recognized');
                if (varInfo.name === varText && varInfo.index !== null) {
                    alarmTexts[varInfo.index] = String(params.value);
                    reply.result = { success: true };
                } else if (varInfo.name === varActive && varInfo.index !== null) {
                    activeBits[varInfo.index] = Boolean(params.value);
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

app.post('/api/jsonrpc', (req, res) => {
    if (Array.isArray(req.body)) {
        return res.json(req.body.map(item => handleSingleRpc(req, item)));
    }
    return res.json(handleSingleRpc(req, req.body || {}));
});

// ---------- Helper HTTP endpoints (optional) ----------
// Quick way to toggle a bit from a browser while testing
app.get('/debug/setActive', (req, res) => {
    const idx = Number(req.query.index);
    const val = req.query.value === 'true';
    if (isNaN(idx) || idx < 0 || idx >= TOTAL_ALARMS) {
        return res.status(400).send('Invalid index');
    }
    activeBits[idx] = val;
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

// Re-armar las alarmas de ejemplo tras un reset (para pruebas repetidas del pulsador)
app.get('/debug/armAlarms', (req, res) => {
    activeBits[0] = true;
    alarmTexts[0] = 'Temperatura alta en Bomba 1';
    activeBits[5] = true;
    alarmTexts[5] = 'Presión baja en Válvula 3';
    activeBits[12] = true;
    alarmTexts[12] = 'Nivel bajo en Tanque 2';
    res.send('Alarmas de ejemplo re-armadas (bits 1, 6 y 13)');
});

// ---------- Simulator configuration endpoints ----------
app.get('/', (req, res) => {
    res.redirect('/manager.html');
});

app.get('/api/config', (req, res) => {
    res.json({ dbName, varActive, varText, varResetFalla });
});

app.post('/api/config', (req, res) => {
    const { dbName: newDb, varActive: newActive, varText: newText } = req.body || {};
    if (newDb && typeof newDb === 'string') dbName = newDb.trim();
    if (newActive && typeof newActive === 'string') varActive = newActive.trim();
    if (newText && typeof newText === 'string') varText = newText.trim();
    res.json({ success: true, dbName, varActive, varText });
});

app.listen(PORT, () => {
    console.log(`PLC‑simulator listening on http://localhost:${PORT}`);
    console.log('JSON‑RPC endpoint: http://localhost:' + PORT + '/api/jsonrpc');
});
