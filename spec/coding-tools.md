# Herramientas de código: implementación y seguimiento

Respaldo previo: `733a841` (continuidad, contexto y configuración del chat).
Objetivo: incorporar todas las mejoras de la auditoría sin perder permisos, aislamiento de workspace ni compatibilidad con terminal, web y subagentes.

## Tareas y criterios de aceptación

- [x] Observaciones por sesión/agente: leer en un agente no habilita escribir desde otro; claves canónicas para aliases de ruta.
- [x] Cobertura de lectura: una lectura parcial permite editar su región; reemplazar el archivo completo exige cobertura completa de la versión vigente. Las lecturas truncadas no autorizan contenido omitido.
- [x] Mutaciones coordinadas: bloqueo por archivo, validación de versión dentro del bloqueo, liberación ante errores y bloqueo ordenado en operaciones con varios archivos. Comprobar de nuevo antes de publicar.
- [x] Validación de edit: rechazar búsqueda vacía, reemplazos ambiguos y operaciones sin cambios; errores con remedios concretos.
- [x] Saltos de línea: coincidencia LF/CRLF conservando BOM, terminadores y regiones no modificadas; sin fuzzy matching ambiguo.
- [x] Lectura paginada: números de línea, rango/total y continuación explícita; límites por caracteres y línea, con acceso al contenido restante de una línea larga; validación de argumentos y archivos binarios.
- [x] Búsqueda de archivos: glob sobre rutas (`**`, `*`, `?`, clases), profundidad sin corte silencioso, máximo real y salida acotada con continuación; omitir directorios generados por defecto y permitir búsquedas explícitas.
- [x] Búsqueda de contenido: filtros de ruta, resultados y contexto acotados, truncamiento y continuación claros; conservar búsquedas literales y regex.
- [x] Parches: agregar, editar, borrar y mover varios archivos; validar todas las operaciones y permisos antes de cambiar archivos; verificar observaciones y versiones de cada destino; presentar diffs y reportar fallos parciales si la publicación falla.
- [x] Diagnósticos de sintaxis: comprobar archivos modificados con herramientas locales disponibles, informar errores nuevos sin confundirlos con los preexistentes ni ejecutar código del proyecto automáticamente.
- [x] LSP: conservar diagnósticos publicados, exponer consulta y reportar cambios después de mutaciones; correlacionar archivo/versión y acotar espera y salida. Mantener navegación existente.
- [x] Integración: schemas, registro, perfiles, permisos, scopes, worktrees, diffs y prompts actualizados para todas las herramientas.
- [x] Regresiones: pruebas aisladas de archivos, concurrencia/agentes, parches, sintaxis, mock LSP, permisos, terminal/web/SDK; sin usar proveedores pagos.

## Verificación

Verificado el 2026-12-01 con proveedores simulados y workspaces descartables:

- Suite completa: 21 grupos aprobados; los dos fallos restantes eran expectativas antiguas de diff y una llamada directa sin propietario. Ambos corregidos y aprobados en la repetición.
- Repetición selectiva: 7 grupos aprobados (unit, coding-tools, LSP, fetch, coding-integration, composer y settings-browser).
- Unit: 121/121; backend de archivos: 47 comprobaciones; configuración en Chrome: 20 comprobaciones.
- Integración real del runtime: read/edit/patch, diffs, deltas LSP y rechazo de propietario falsificado.
- Parseo de web y terminal: 60 y 52 módulos validados; comprobaciones de sintaxis JavaScript y git diff --check correctas.

El runner copia las fuentes a una carpeta temporal sin credenciales y conserva sus logs. No remonta el workspace de una instancia activa. En Windows: `pwsh -File tests/run.ps1`; para repetir grupos concretos: `-Only 'unit,coding-tools,lsp,coding-integration'`.

## Estado

Implementación y regresiones completadas. La auditoría reprodujo y corrigió observación compartida entre agentes, sobrescritura tras leer una sola línea, edición con búsqueda vacía, incompatibilidad LF/CRLF y búsqueda con profundidad oculta y más de 500 resultados.

## Límites conocidos

- Los bloqueos coordinan las herramientas de Lampson. Un editor externo puede escribir entre la última comprobación y el renombrado atómico; no se promete exclusión sobre programas ajenos.
- Un parche valida todos sus destinos antes de publicar, pero el sistema de archivos no ofrece una transacción multiarquivo. Ante un fallo de publicación se informa qué archivos ya cambiaron.
- LSP necesita un servidor configurado y disponible. Los diagnósticos sin versión se identifican como tales; ausencia o demora no se presenta como archivo libre de errores.
- Las comprobaciones de sintaxis dependen de los analizadores locales disponibles. No ejecutan el código del proyecto ni instalan dependencias. En agentes con scopes se omite la comprobación de imports Synsema.
- Find omite directorios generados por defecto; no interpreta .gitignore. Grep usa ripgrep cuando está disponible y conserva su semántica regex; ofrece un respaldo con el motor Rust de Synsema.
- Reiniciar la instancia de Lampson para cargar los módulos actualizados.
