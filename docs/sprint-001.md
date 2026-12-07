# Sprint 001 — Implementación del servidor

El Product Owner autorizó la implementación del Sprint 001 tras el merge del Sprint 000 en `a4a84977fad8c6e13d52d0f4f0dd762765a992ad`. La revisión de este sprint está pendiente.

| Criterio | Evidencia |
| --- | --- |
| AC-101 Conservar y registrar las 20 herramientas | El cliente MCP conecta por stdio, verifica los nombres y orden de Discovery y ejecuta una llamada por herramienta con el rol base. |
| AC-102 Acotar permisos, alcance y recursos | Pruebas de validación, truncamiento, TLS remoto obligatorio, superusuario rechazado e identificadores de consultas filtrados por base. Una sentencia bloqueada devuelve `QUERY_TIMEOUT` y la siguiente llamada funciona. |
| AC-103 Mantener diagnósticos cuando una capacidad opcional falta | Casos de extensión ausente o inaccesible contra PostgreSQL. Clasificación de módulo no cargado y versión incompatible cubierta por pruebas unitarias. |
| AC-104 Demostración y compatibilidad verificables | Suite stdio ejecutada con Node.js 24.22.3 sobre binarios PostgreSQL 16.16, 17.12 y 18.7 en Linux x86-64. Compose documentado y pendiente de ejecución. |

## Decisiones de implementación

- El stack sigue Sprint 000. Se fijan el SDK MCP TypeScript 2.4.0, `pg` y Zod en un lockfile. El catálogo de SpecForge de la revisión usada no incluye una plantilla MCP stdio, así que se creó el proyecto TypeScript directamente.
- Los contadores PostgreSQL de 64 bits se conservan como cadenas cuando el driver los devuelve así. Los índices con cero escaneos mantienen una ventana desconocida. La topología de réplica se describe por lo observado y distingue visibilidad limitada de ausencia de flujos activos.
- `pg_stat_statements` se admite en `public` para mantener consultas fijas con esquema calificado. La ubicación alternativa devuelve un error de capacidad controlado. Las pruebas con dos bases verifican que el modo ampliado siga limitado a la base configurada.
- El tope de salida se aplica al resultado MCP completo, incluidas las representaciones de texto y estructurada, antes del sobre JSON-RPC.
- Las pruebas usan datos sintéticos e instancias locales. Queda por validar Docker Compose, ARM64 y una topología de réplica activa. Los límites son valores iniciales orientados a pruebas y se deben medir con catálogos representativos.
