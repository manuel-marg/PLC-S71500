# AGENTS.md - Reglas, Convenciones y Estándares del Proyecto

## 1. Visión General del Proyecto
Este proyecto está orientado al diseño, desarrollo y despliegue de **Aplicaciones Web Definidas por el Usuario (User-Defined Web Pages)** alojadas en el servidor web integrado de controladores Siemens SIMATIC (**S7-1200 G2** y **S7-1500**).
A través de estas aplicaciones se monitorean y controlan variables del proceso en tiempo real interactuando con la **SIMATIC S7 Web API (JSON-RPC 2.0)** sobre HTTPS.

---

## 2. Convenciones de Arquitectura y Estructura del Repositorio

```
PLC S71500/
├── AGENTS.md                                # Reglas del proyecto, estándares y guías para agentes IA
├── MEMORY.md                                # Memoria persistente, configuración del entorno y notas
├── SKILL.md                                 # Guía operativa y procedimientos repetibles de despliegue y API
├── SIMATIC_S7_1200_G2_WebServer_Guide_en.pdf# Documento oficial de referencia Siemens (SIOS)
└── WebPage/
    └── BasicWeb/                            # Aplicación web base de ejemplo
        ├── index.html                       # Interfaz visual de usuario
        ├── script.js                        # Lógica de conexión con S7 Web API (JSON-RPC 2.0)
        ├── jquery-3.7.1.min.js              # Librería para llamadas AJAX / DOM
        └── WebAppConfig.json                # Manifiesto de configuración para Web Application Manager
```

### Reglas para nuevas aplicaciones web:
1. Cada aplicación web independiente debe residir en su propia carpeta dentro de `WebPage/<NombreApp>/`.
2. Toda aplicación debe contener un archivo de configuración `WebAppConfig.json` válido en su raíz.
3. El archivo principal debe ser `index.html` (o el especificado en `default_page` del manifiesto).
4. Todas las rutas a recursos (CSS, JS, imágenes) deben ser relativas (`./` o directamente el nombre del recurso) para garantizar compatibilidad con el enrutamiento de la CPU (`https://<IP_PLC>/~<NombreApp>/`).

---

## 3. Estándares Técnicos de la S7 Web API

### 3.1 Protocolo de Comunicación
- **Estándar:** JSON-RPC 2.0.
- **Protocolo de transporte:** HTTPS POST al endpoint de la CPU: `https://<IP_DEL_PLC>/api/jsonrpc`.
- **Content-Type:** `application/json`.
- **Estructura base de cada petición:**
  ```json
  {
    "jsonrpc": "2.0",
    "method": "<NombreDelMetodo>",
    "params": { ... },
    "id": 1
  }
  ```

### 3.2 Autenticación y Ciclo de Sesión
- Métodos requeridos: `Api.Login` y `Api.Logout`.
- El token obtenido en la respuesta de `Api.Login` (`result.token`) debe incluirse en todas las solicitudes posteriores en la cabecera HTTP:
  ```http
  X-Auth-Token: <sessionToken>
  ```
- Se debe gestionar el tiempo de inactividad (`runtime_timeout`) y manejar adecuadamente la renovación o reconexión en caso de error HTTP 401 o código de error JSON-RPC de sesión expirada.

### 3.3 Convención de Nombres de Variables (Tags)
- Formato de acceso a variables en bloques de datos:
  `"\"<NombreDB>\".<NombreVariable>"` (ejemplo: `"\"DataFromWeb\".TagBool"`).
- Para variables en subestructuras: `"\"DataFromWeb\".Motor.Speed"`.
- Los bloques de datos en TIA Portal deben tener habilitadas las opciones de lectura y escritura para Web API (`Accessible from HMI/OPC UA/Web API` y `Writable from HMI/OPC UA/Web API`).

---

## 4. Guardarraíles de Seguridad Industrial y Buenas Prácticas

> [!CAUTION]
> Estás interactuando con hardware industrial que puede controlar maquinaria, actuadores y procesos físicos. Sigue estrictamente estas directrices:

1. **Nunca realizar escrituras automáticas cíclicas en bucles rápidos:**
   - No implementar `setInterval` de escritura sin intervención del operador o sin throttling estricto.
   - Para lecturas periódicas (polling de monitoreo), mantén frecuencias razonables (ej. $\ge 500$ ms - 1000 ms) para no sobrecargar el tiempo de ciclo de la CPU del PLC.
2. **Validación estricta en el cliente (Front-End) antes de enviar `PlcProgram.Write`:**
   - Validar rangos numéricos (mínimos, máximos, valores negativos/positivos).
   - Validar tipos de datos (evitar enviar `string` a variables `Int` o `Real`).
   - Parsear y formatear adecuadamente los valores (`parseInt()`, `parseFloat()`, booleanos reales).
3. **Confirmación de acciones críticas:**
   - Cualquier acción que active motores, válvulas, calentadores o cambie consignas críticas debe requerir confirmación explícita (diálogo modal de confirmación o mecanismo de seguridad de dos pasos).
4. **Manejo de desconexiones y estados seguros:**
   - Si la comunicación HTTPS con el PLC falla repetidamente, la interfaz de usuario debe pasar inmediatamente a un estado visual de alerta ("Desconectado / Sin comunicación con PLC") y deshabilitar botones de control para evitar comandos accidentales con datos obsoletos.
5. **Credenciales predefinidas y auto-login (permitido en este proyecto):**
   - En las aplicaciones web servidas desde el PLC de este repositorio se permite definir el usuario y la contraseña en el JavaScript (por ejemplo `DEFAULT_USER` / `DEFAULT_PASSWORD`) y activar el inicio de sesión automático (`AUTO_LOGIN = true`) para que el panel de operador quede listo sin exigir credenciales manuales.
   - El formulario manual de inicio de sesión se conserva como respaldo, pero no es obligatorio utilizarlo.
   - Esta excepción aplica a despliegues internos y controlados (servidor web de la CPU dentro de la red industrial); no autoriza publicar credenciales en servicios accesibles desde Internet.

---

## 5. Directrices de Codificación para Front-End
- **HTML5:** Semántico, claro y accesible.
- **CSS:** Responsive (diseño adaptable mediante Flexbox/Grid y Media Queries), optimizado para tabletas industriales, smartphones y pantallas de operador. Colores contrastados y legibles en entorno industrial.
- **JavaScript:** Código estructurado, preferiblemente modular. Manejo explícito de Promesas / `async/await` o callbacks seguros con captura de errores `try...catch` o callbacks `error` de AJAX.
- **Feedback Visual:** Todo botón de lectura o escritura debe ofrecer retroalimentación inmediata al usuario (indicador de carga, cambio de color, confirmación de éxito o mensaje claro de fallo).
