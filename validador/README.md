# Validador de asistencia · CMC

Página web para validar los reportes de asistencia de **WebEx y Zoom** contra la base de médicos del Colegio, aprobar inscritos de Zoom y generar la **lista para certificados** en Excel.

Todo se procesa dentro del navegador: los reportes de asistentes no se suben a ningún servidor. Lo único que se descarga de internet es la base de médicos desde su hoja de Google.

## Dirección

Una vez publicada en GitHub Pages:

```
https://mangelcamacho02-dotcom.github.io/CMN2026/validador/
```

(GitHub Pages publica la rama elegida en **Settings → Pages**. Si esta carpeta está en otra rama, únala primero a esa rama.)

## Primera vez: conectar la hoja de Google

La dirección de la hoja **no está escrita en el código**, porque este repositorio y la página son públicos. Se configura así:

1. Abra la página y vaya a **Base de médicos → Conexión con Google Sheets**.
2. Pegue el enlace de la hoja (el de la barra de direcciones de Google Sheets) y clic en **Guardar y sincronizar**.
3. Clic en **Copiar enlace para el equipo** y envíelo al personal autorizado. Ese enlace (`…/validador/#hoja=…`) abre la página ya conectada.

La hoja debe estar compartida como **“Cualquier persona con el enlace – Lector”** y tener:

| Pestaña | Columnas |
|---|---|
| Primera pestaña | `Codigo Profesional`, `Nombre` |
| `Hoja 2` (personal interno, opcional) | `Nombre`, `Correo` |

> Si prefiere que la página quede conectada para cualquiera que la abra, escriba el ID de la hoja en `CONFIG.SHEET_ID`, al inicio de `app.js`. Tenga en cuenta que entonces cualquier persona con la dirección de la página podrá ver la base y la lista de personal interno.

## Qué hace

- **Revisión:** consolida cada asistente (suma reconexiones sin contar dos veces las conexiones simultáneas), valida el código y el nombre contra el Colegio, aplica el tiempo mínimo y sugiere códigos por nombre.
- **Aprobar inscritos:** decide a quién aprobar en Zoom y copia los correos.
- **Asistentes:** tiempo por persona y distribución por provincia.
- **Base de médicos:** sincronización, carga desde archivo y consulta rápida.
- **Ayuda:** guía paso a paso y preguntas frecuentes.

## Mejoras de esta versión (respecto al archivo HTML único)

- Publicable en GitHub Pages, separado en `index.html`, `styles.css` y `app.js`.
- **Conexión configurable** con la hoja de Google, sin dejarla escrita en el código público, y enlace para compartir con el equipo.
- **El trabajo se guarda solo:** el último reporte de cada sección y todas las correcciones sobreviven a recargar o cerrar la página. Botón **Cerrar reporte** para borrarlo.
- **Funciona sin internet** después de la primera visita y se puede **instalar como aplicación** (Chrome o Edge).
- **ExcelJS incluido en el repositorio:** los informes en Excel se generan aunque falle la CDN.
- **Protección en los CSV:** un nombre escrito como fórmula (`=…`) por un asistente no se ejecuta al abrir el archivo en Excel.
- Validación del archivo antes de leerlo (formato y tamaño máximo de 25 MB).
- Sección de **Ayuda** con preguntas frecuentes.
- **Atajos de teclado:** `/` buscar, `Esc` limpiar la búsqueda, `Alt + 1…5` cambiar de sección.
- Vista de impresión limpia de la tabla de resultados.

## Archivos

| Archivo | Qué es |
|---|---|
| `index.html` | Estructura de la página |
| `styles.css` | Estilos (modo claro y oscuro automáticos) |
| `app.js` | Toda la lógica |
| `sw.js`, `manifest.webmanifest`, `icon.svg` | Uso sin conexión e instalación como aplicación |
| `vendor/exceljs.min.js` | ExcelJS 4.4.0 (licencia MIT en `vendor/LICENSE-exceljs.txt`) |
