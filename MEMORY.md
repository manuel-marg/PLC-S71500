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
   - Variables requeridas para la aplicación de alarmas:
     - `Alarms_Active`: `Array[0..63] of Bool` (Lectura cíclica en bloque de los 64 bits de estado de alarma).
     - `Alarms_Text`: `Array[0..63] of String[40]` (Descripciones textuales de las alarmas, lectura al iniciar y escritura bajo demanda).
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
