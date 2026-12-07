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
- Las pruebas usan datos sintéticos e instancias locales. Los límites iniciales para las pruebas son 1 s de espera del pool, 5 s por sentencia, 4 llamadas/conexiones concurrentes y 64 KiB por respuesta MCP serializada (sin el sobre JSON-RPC); no son valores ajustados para cargas de producción.

## Validación local en macOS ARM64 — 2026-12-07

Se partió de una clonación limpia de `origin/codex/sprint-001-mcp-implementation`. `git fetch origin` terminó y `git pull --ff-only` indicó que la rama estaba al día. El HEAD remoto y local inicial fue `e6458f13a2b23ac66baf6f1c1400d7ecf0edca86` (el commit Linux ARM64 citado como base de validación).

| Componente | Resultado observado |
| --- | --- |
| Host | macOS 15.7.9, Darwin 24.6.0, `arm64` |
| Node.js | 24.23.0, `arm64` (Node 24.22.3 fue el resultado del checkpoint anterior) |
| npm | 11.21.3; `npm ci` agregó 69 paquetes, auditó 70 y reportó 0 vulnerabilidades |
| Docker Desktop | 4.43.2; cliente/servidor Docker 28.3.2; contexto `desktop-linux` |
| Docker Compose | v2.38.2-desktop.1 |
| PostgreSQL de Compose | Imagen `postgres:18`, `linux/arm64`, digest `sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328`; servidor PostgreSQL 18.7 |
| Build e integración | `npm run test:integration`: build TypeScript aprobado; 1 archivo y 26/26 pruebas aprobadas (6.87 s en la ejecución posterior al ajuste descrito abajo) |

Node 24.23.0 se descargó en `/tmp` desde la distribución oficial de macOS ARM64 y su SHA-256 se contrastó con `SHASUMS256.txt`. La advertencia de instalación fue que el script de `fsevents` no estaba aprobado por npm; no hubo vulnerabilidades y no impidió ejecutar la suite.

La evidencia remota Linux ARM64 indicada para este sprint es el [job de GitHub Actions](https://github.com/SalvadorAndrade/mcp-postgresql/actions/runs/47771684793/job/146469375574): Compose verificó `linux/arm64`, PostgreSQL 18.7 y 26/26 pruebas aprobadas. El job se ejecutó en `validate/postgresql-arm64` sobre `a00b4bee27af62e33065b6aaea6ce2a2d9f84fe2`, descendiente de `e6458f13a2b23ac66baf6f1c1400d7ecf0edca86`; por precisión, el SHA del job no era el HEAD de la rama del PR.

### Réplica local y privacidad de la respuesta

Sobre la instancia descartable de Compose se creó un rol `REPLICATION`, se habilitó la regla HBA solo en el contenedor local y se hizo un `pg_basebackup` hacia una réplica efímera, sin publicar puertos. La tabla sintética `demo_inventory` apareció con las dos filas en la réplica y `pg_is_in_recovery()` devolvió `true`. Se creó un slot físico sintético para comprobar que ni siquiera `include_slot_metadata: true` revela su nombre. Se concedió `pg_read_all_stats` únicamente para los dos casos de visibilidad ampliada y se revocó al terminar.

| Caso de `get_replication_status` contra el primario | Respuesta observada |
| --- | --- |
| Réplica conectada, rol ampliado, `include_slot_metadata: true` | `status: ok`, `visibility: expanded`, `topology: observed`; fila `sender` con `state: streaming`, `sync_state: async`, `wal_bytes_pending: 0`; el slot devuelve solo `slot_type: physical`, `active: false`, sin nombre. |
| Réplica detenida, rol ampliado, `include_slot_metadata: true` | `status: ok`, `visibility: expanded`, `topology: no_active_streams`; el slot restante aparece como `physical`, `active: false`. |
| Rol base sin `pg_read_all_stats`, réplica detenida | `status: ok`, `visibility: partial`, `topology: visibility_limited`; devuelve solo estado del servidor, sin filas de sender/receiver/slot. |

En los tres resultados serializados se comprobó ausencia de la subred/IP del contenedor, alias/hostname y nombre sintético del slot. La respuesta visible es una observación del primario; no afirma estado global del clúster.

La configuración descartable necesitó una regla HBA local para permitir `REPLICATION` desde la subred interna de Compose; la primera conexión sin esa regla fue rechazada por PostgreSQL y se corrigió antes de la prueba. La prueba de desconexión también reveló que `topology` era `observed` cuando quedaba solo un slot físico inactivo. Se ajustó `get_replication_status` para marcar `observed` solo si existe una fila sender o receiver. Después del cambio se repitieron build y las 26 pruebas de integración, y se volvieron a comprobar los tres casos de replicación.

## Estado de revisión

La validación documentada no acepta ni fusiona el Sprint 001. El PR #2 permanece en borrador; Sprint 001 sigue pendiente de revisión/autorización del Product Owner. Sprint 002 y cualquier release quedan fuera de autorización.
