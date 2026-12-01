# MEMORY.md - Memoria Persistente y Decisiones de Arquitectura

## 1. Identificación y Alcance del Proyecto
- **Entorno:** Controladores lógicos programables Siemens SIMATIC S7-1500 y S7-1200 G2.
- **Mecanismo Web:** Servidor web integrado en la CPU con soporte de **S7 Web API**.
- **Independencia de Desarrollo:** A diferencia de las páginas web antiguas de Siemens (AWP) que requerían compilar bloques DB HTML dentro de TIA Portal, las aplicaciones web basadas en **Web API** se desarrollan con herramientas web estándar (HTML, CSS, JS) y se descargan a la CPU mediante la herramienta externa **Web Application Manager** sin necesidad de recompilar el programa PLC.

---

## 2. Parámetros de Red y Entorno por Defecto
- **Dirección IP del PLC (estándar de laboratorio/fábrica):** `192.168.0.1` (Interfaz PROFINET X1).
- **Protocolo y Puerto:** HTTPS (Puerto 443).
- **Ruta del Endpoint Web API:** `https://192.168.0.1/api/jsonrpc`.
- **Ruta de acceso web a la aplicación:** `https://192.168.0.1/~<NombreWebApp>` (Ejemplo: `https://192.168.0.1/~BasicWeb`).
  *(El carácter virgulilla `~` es obligatorio para acceder a aplicaciones web de usuario).*

---

## 3. Credenciales de Referencia (Siemens Application Example)
Según la guía oficial `SIMATIC_S7_1200_G2_WebServer_Guide_en.pdf`:
| Ámbito / Rol | Usuario | Contraseña | Permisos requeridos |
|---|---|---|---|
| Protección de Proyecto TIA Portal | `UserAdministrator` | `Siemens123!` | Administración total del proyecto |
| Usuario Web API y TIA Download | `User` | `Siemens123!` | Rol "WebServer": lectura/escritura de datos de proceso, administración de páginas web de usuario |

---

## 4. Requisitos de Configuración en TIA Portal (STEP 7 Professional V20)
Para que la Web API funcione correctamente con la aplicación web:
1. **Activación del Web Server:**
   - En propiedades de la CPU -> `General` -> `Web server` -> activar casilla `Activate web server on this module`.
   - En propiedades de la interfaz PROFINET X1 -> `Web server access` -> marcar `Enable web server via IP address of this interface`.
2. **Protección del Proyecto y Certificados:**
   - En `Security Settings` -> `Settings` -> `Project Protection` -> activar `Protect this project`.
   - Se generan certificados digitales del servidor (CA y Device Certificate).
3. **Gestión de Usuarios y Roles (`Users and roles`):**
   - Crear rol con permisos:
     - `Web server - Access to process data (read)`
     - `Web server - Access to process data (write)`
     - `Web server - User-defined web pages (open)`
     - `Web server - User-defined web pages (manage)`
   - Asignar este rol al usuario que se conectará desde la web.
4. **Bloques de Datos (Data Blocks - DB):**
   - Nombre por defecto: `DataFromWeb` (o `DB_Alarms`).
   - Variables requeridas para la aplicación de alarmas (arreglos con índice base 1):
     - `AlarmBits`: `Array[1..64] of Bool` (Lectura cíclica en lote de los 64 bits de estado de alarma).
     - `AlarmString`: `Array[1..64] of String[40]` (Descripciones textuales de las alarmas, lectura al iniciar y escritura bajo demanda).
     - `AlarmTime`: `Array[1..64] of DTL` (Fecha y hora REAL de activación de cada alarma; el PLC la estampa en el flanco de subida y la web solo la lee. La columna "Fecha y hora" de la web se alimenta de este arreglo).
     - `Empuje_Rest_Horas`, `Empuje_Rest_Minutos`, `Empuje_Rest_Segundos`: `Int` de solo lectura (tiempo restante para el próximo empuje del vagón del horno túnel; el PLC los decrementa cíclicamente y la web los muestra en el indicador flotante "Próximo empuje").
     - `Btn_Rst_Falla_Web` y `Btn_Empuje_Web`: `Bool` escritos por la web como pulso momentáneo (500 ms en TRUE); el PLC debe consumirlos POR FLANCO (R_TRIG). `Btn_Empuje_Web` adelanta el empuje del vagón cuando el operador lo considera necesario (p. ej. tras perder el conteo por falla eléctrica).
   - **Atributos obligatorios en TIA Portal:** Marcar casillas `Accessible from HMI/OPC UA/Web API` y `Writable from HMI/OPC UA/Web API`.

---

## 5. Aplicaciones Creadas en el Proyecto
1. **`WebPage/BasicWeb/`:** Aplicación de ejemplo original de Siemens (login, TagBool, TagInt con slider y botones).
2. **`WebPage/Alarms/`:** Aplicación de monitoreo y gestión de 64 alarmas industriales con `water.min.css` (offline), lectura por lotes de bits, inicio de sesión automático silencioso (con auto-reconexión ante vencimiento de token) y modo de servicio para modificar textos en caliente directamente en el DB del PLC.

---

## 6. Herramienta de Despliegue: Web Application Manager
- **Origen:** Repositorio oficial Siemens en GitHub (`siemens/simatic-s7-webserver-api`).
- **Capacidad:** Puede conectarse directamente a la IP del PLC mediante la Web API y cargar carpetas web completas con sus subcarpetas y archivos.
- **Límite del PLC:** La CPU del PLC soporta un máximo de **4 aplicaciones web definidas por el usuario** simultáneamente.
- **Archivo de configuración (`WebAppConfig.json`):**
  - Generado o editado para describir el nombre de la app, página de inicio (`default_page`), tipo (`User`), estado (`Enabled`), etc.

---

## 6. Particularidades y Lecciones Aprendidas
1. **Certificados TLS / HTTPS autofirmados:**
   - La primera vez que se abre la URL del PLC en un navegador web (`https://192.168.0.1/~BasicWeb`), el navegador mostrará advertencia de "Conexión no segura" porque el certificado es autofirmado por el PLC. Es necesario aceptar la excepción de seguridad o importar el certificado raíz de la CPU en el almacén de certificados del sistema operativo.
2. **Formato estricto de identificador de variables en JSON-RPC:**
   - La Web API espera las comillas dobles escapadas rodeando el nombre del DB si contiene caracteres especiales o nombres estándar de DB: `"\"DataFromWeb\".TagBool"`.
3. **Modo `simple` vs `raw`:**
   - En modo `"simple"`, los valores se leen y escriben en tipos primitivos estándar de JSON (booleanos como `true`/`false`, enteros/flotantes como números directos, strings como cadenas).
   - Siempre preferir el modo `"simple"` para evitar decodificaciones binarias complejas.
4. **Tipo `DTL` en la Web API:**
   - Un `DTL` leído con `PlcProgram.Read` (modo `simple`) viaja como objeto JSON: `{ "YEAR": 2025, "MONTH": 5, "DAY": 17, "WEEKDAY": 7, "HOUR": 14, "MINUTE": 30, "SECOND": 45, "NANOSECOND": 0 }` (mes 1-12; `WEEKDAY`: 1 = domingo; `NANOSECOND` en nanosegundos).
   - En el simulador (`Simulator/server.js`) la función `nowDtl()` genera ese mismo objeto con la hora local, y `setAlarmBit()` estampa `AlarmTime[i]` en el flanco de subida de cada alarma (TRUE sobre TRUE no regenera la estampa; re-activación sí).
   - La web convierte el DTL con `parseDtl()` y lo formatea como `dd/mm/aa - HH:MM:SS` con `formatDtl()`. Si el DTL no puede leerse, usa la hora local de detección como respaldo (cooldown de reintento: 15 s).
5. **Patrón de botones pulsadores web (`Btn_*_Web`):**
   - Toda acción crítica desde la web (reset de fallas, forzar empuje, futuros comandos) usa el mecanismo compartido `sendPlcPulse()` / `releasePlcPulse()` de `WebPage/Alarms/script.js`: confirmación previa (`confirm()`), Write TRUE, espera de 500 ms, Write FALSE con hasta 3 reintentos (nunca dejar el bit pegado en TRUE) y bloqueo anti doble-tap por variable (`activePulses`).
   - El PLC SIEMPRE consume estos bits por flanco (R_TRIG); un pulso = una sola acción.
6. **Manejo de HTTP 401 en `sendJsonRpcRequest` (lección de robustez):**
   - Ante un 401 el handler SIEMPRE invoca `onError` además de lanzar el re-login silencioso: si solo re-autenticara y retornara, los pulsadores quedarían con el bloqueo `activePulses` colgado (botón deshabilitado) y el `releasePlcPulse` perdería la cadena de reintentos dejando el bit pegado en TRUE en el DB (sin flanco nuevo, la acción no se puede repetir).
   - `Api.Logout` está excluido del re-login automático: si el operador cerró sesión, la sesión no debe resucitarse.
   - Verificado con inyección de fallas del simulador: `/debug/fail401?count=N` responde 401 en las próximas N peticiones JSON-RPC.
7. **Estado "Sin comunicación" (AGENTS.md §4.4) y distinción transporte vs error de variable:**
   - Solo los fallos de TRANSPORTE (red caída, timeout, respuesta anómala) incrementan el contador de fallos consecutivos (`COMMS_FAIL_THRESHOLD = 3`, ~3 s de polling). Un error JSON-RPC de una variable (p.ej. `AlarmTime` aún no existe en el DB) o un HTTP 401 (el servidor respondió = comunicación OK) NO cuentan.
   - Al llegar al umbral: badge y banner rojos "Sin comunicación con el PLC", tabla de alarmas oculta (no mostrar datos obsoletos), botones RESET/FORZAR EMPUJE deshabilitados y countdown en `--:--:--`. El polling NO se detiene (es el mecanismo que detecta la recuperación).
   - La recuperación es automática: una lectura exitosa restablece el estado conectado; un HTTP 401 dispara el re-login silencioso (helper común `manejarSesionExpirada`).
   - Fidelidad del simulador: ante token inválido/ausente, `Simulator/server.js` responde **HTTP 401** (igual que el PLC real), NO un HTTP 200 con el error JSON-RPC en el cuerpo; así el flujo de re-login de la web se prueba en condiciones reales.
8. **Validación estricta del countdown de empuje (lección de robustez):**
   - `Number(null)`, `Number("")` y `Number(false)` dan `0`: convertir antes de validar haría pasar una variable vacía/mal tipada del DB como `00:00:00` (empuje inminente falso). Validar SIEMPRE el tipo crudo primero (`typeof v === "number" && Number.isInteger(v)`) y luego el rango (horas 0-999, minutos/segundos 0-59; un `99:99:99` también es un DB mal configurado).
   - Un valor no numérico o fuera de rango NO cuenta como fallo de transporte (la comunicación funciona): muestra `--:--:--` con log de cooldown, sin tocar el contador de caída de comunicación.
   - Verificado con inyección de valores crudos del simulador: `/debug/empujeInvalido?pos=0|1|2&raw=null|false|vacio|float|<numero>|<texto>` (limpiar con `?clear=1`).
