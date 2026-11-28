# SKILL.md - Procedimientos y Flujos de Trabajo: S7 Web API & Web Pages

Este archivo contiene los procedimientos estándar, plantillas de código y guías operativas repetibles para desarrollar, configurar y desplegar aplicaciones web en controladores Siemens S7-1200 G2 y S7-1500.

---

## Flujo de Trabajo 1: Integración con la S7 Web API (JSON-RPC 2.0)

La comunicación se basa en llamadas POST a `https://<PLC-IP>/api/jsonrpc`.

### 1.1 Estructura del Cliente Web API (JavaScript)

A continuación se muestra un cliente modular en JavaScript moderno (`fetch`) que encapsula la autenticación, lectura y escritura:

```javascript
class S7WebApiClient {
  constructor(baseUrl = "https://192.168.0.1") {
    this.endpoint = `${baseUrl}/api/jsonrpc`;
    this.token = null;
    this.requestId = 1;
  }

  // Enviar comando JSON-RPC
  async sendRequest(method, params = {}) {
    const payload = {
      jsonrpc: "2.0",
      method: method,
      params: params,
      id: this.requestId++
    };

    const headers = {
      "Content-Type": "application/json"
    };

    if (this.token) {
      headers["X-Auth-Token"] = this.token;
    }

    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(`HTTP Error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    if (data.error) {
      throw new Error(`Web API Error [${data.error.code}]: ${data.error.message}`);
    }

    return data.result;
  }

  // 1. Iniciar Sesión (Api.Login)
  async login(username, password) {
    const result = await this.sendRequest("Api.Login", {
      user: username,
      password: password
    });
    this.token = result.token;
    return this.token;
  }

  // 2. Cerrar Sesión (Api.Logout)
  async logout() {
    const result = await this.sendRequest("Api.Logout");
    this.token = null;
    return result;
  }

  // 3. Leer Variable (PlcProgram.Read)
  async readVariable(varName, mode = "simple") {
    return await this.sendRequest("PlcProgram.Read", {
      var: varName,
      mode: mode
    });
  }

  // 4. Escribir Variable (PlcProgram.Write)
  async writeVariable(varName, value, mode = "simple") {
    return await this.sendRequest("PlcProgram.Write", {
      var: varName,
      mode: mode,
      value: value
    });
  }
}
```

---

## Flujo de Trabajo 2: Plantilla de Configuración `WebAppConfig.json`

Cada proyecto web en la carpeta `WebPage/<NombreApp>/` debe incluir su archivo `WebAppConfig.json`.

### 2.1 Estructura del Archivo
```json
{
  "name": "BasicWeb",
  "state": 1,
  "type": 1,
  "redirect_mode": 0,
  "default_page": "index.html",
  "directoriesToIgnoreForUpload": [
    ".git",
    "node_modules"
  ],
  "resourcesToIgnoreForUpload": [
    "*.bak",
    "*.tmp"
  ],
  "fileExtensionsToIgnoreForUpload": [
    ".psd",
    ".scss"
  ],
  "protectedResources": [],
  "pathToWebAppDirectory": ""
}
```

### 2.2 Significado de Campos Clave
- `name`: Nombre con el que se registrará la aplicación en la CPU (aparecerá en la URL: `https://<IP>/~<name>`).
- `state`: `1` (Habilitado / Enabled) o `0` (Deshabilitado / Disabled).
- `type`: `1` (Tipo de usuario / User).
- `redirect_mode`: `0` (None), `1` (Redirect), `2` (Forward).
- `default_page`: Archivo inicial servido (por defecto `index.html`).

---

## Flujo de Trabajo 3: Configuración Paso a Paso en TIA Portal

Para garantizar que el PLC responda a la Web API y permita el despliegue:

```mermaid
flowchart TD
    A[1. Iniciar TIA Portal V20] --> B[2. Configurar Interfaz PROFINET X1 con IP 192.168.0.1]
    B --> C[3. Habilitar Servidor Web en PROFINET y en CPU]
    C --> D[4. Proteger Proyecto en Security Settings]
    D --> E[5. Crear Rol WebServer con permisos de Proceso y Web]
    E --> F[6. Crear Usuario y asignar Rol]
    F --> G[7. Crear Bloque de Datos DB DataFromWeb con tags accesibles]
    G --> H[8. Compilar y Descargar al PLC S7]
```

### Checklist Rápido de TIA Portal:
- [ ] **IP Asignada:** `192.168.0.1` en PROFINET Interface X1.
- [ ] **Web Server en Interfaz:** Casilla `Enable web server via IP address of this interface` activada.
- [ ] **Web Server en CPU:** Casilla `Activate web server on this module` activada.
- [ ] **Project Protection:** Activada con contraseña maestra para habilitar gestión de certificados.
- [ ] **Rol WebServer:** Permisos de lectura (`Read process data`), escritura (`Write process data`), y gestión web (`User-defined web pages`).
- [ ] **Usuario creado:** Usuario asignado con el rol anterior y contraseña configurada.
- [ ] **Data Block (DB):** Atributos `Accessible from HMI/OPC UA/Web API` y `Writable from HMI/OPC UA/Web API` marcados en cada variable requerida.

---

## Flujo de Trabajo 4: Despliegue con Web Application Manager

1. Descargar o ejecutar `WebApplicationManager.exe` desde el repositorio oficial `siemens/simatic-s7-webserver-api`.
2. **Configurar la Aplicación Web:**
   - Hacer clic en `Edit Web Application(s) or create config`.
   - Seleccionar el directorio de la carpeta web (`WebPage/<NombreApp>`).
   - Confirmar `DefaultPage` (`index.html`), `State` (`Enabled`) y `Type` (`User`).
   - Guardar configuración (`Save configuration`).
3. **Configurar el Rack / PLC:**
   - Hacer clic en `Edit Plc Rack configuration(s) or create config`.
   - Asignar nombre (ej. `plc1`) y agregar la IP del controlador (ej. `192.168.0.1`).
   - Guardar configuración.
4. **Desplegar:**
   - En la pantalla principal, pasar la aplicación y el rack a la columna derecha con el botón `>`.
   - Hacer clic en `Start Deployment`.
   - Ingresar credenciales del usuario con permisos web (`User` / `Siemens123!`).
   - Confirmar y esperar el mensaje de descarga exitosa.
5. **Verificación en Navegador:**
   - Navegar a `https://192.168.0.1/~<NombreApp>`.
   - Aceptar la advertencia de certificado autofirmado.
   - Probar inicio de sesión, lectura y escritura de tags.

---

## Flujo de Trabajo 5: Resolución de Problemas (Troubleshooting)

| Síntoma / Error | Causa Probable | Solución |
|---|---|---|
| Advertencia de certificado SSL en el navegador | Certificado autofirmado generado por la CPU del PLC | Continuar (Avanzado -> Acceder a sitio no seguro) o exportar e instalar el certificado CA del PLC en el navegador. |
| Error `401 Unauthorized` en `Api.Login` | Usuario o contraseña incorrectos en TIA Portal | Verificar que el usuario exista en TIA Portal bajo `Security Settings > Users and roles` y que el proyecto esté descargado en la CPU. |
| Error al escribir (`PlcProgram.Write` falla) | Permiso de escritura denegado o DB no accesible | Verificar que el rol del usuario tenga `Write process data` y que el tag en el DB tenga la casilla `Writable from HMI/OPC UA/Web API` activada. |
| Error `Variable not found` | Sintaxis incorrecta en el nombre de la variable | Asegurar el formato exacto con comillas dobles en el DB: `"\"DataFromWeb\".TagInt"`. |
| Error al conectar con Web Application Manager | IP inalcanzable o puerto 443 bloqueado | Comprobar ping a la IP del PLC y asegurar que la tarjeta de red de la PC esté en el mismo rango de subred (ej. `192.168.0.100 / 255.255.255.0`). |
