# MCP PostgreSQL

Servidor MCP local por stdio para observabilidad de PostgreSQL. Expone 20 diagnósticos de metadatos, estadísticas, sesiones, bloqueos, réplica y caché. Cada herramienta usa consultas predefinidas y parámetros validados. El servidor abre transacciones de solo lectura y rechaza roles de superusuario.

## Instalación y conexión

Requiere Node.js 24. Desde este repositorio:

```sh
npm ci
npm run build
```

Configura al cliente MCP para lanzar el binario de Node con `/ruta/absoluta/mcp-postgresql/dist/server.js` como único argumento. Pasa la configuración por el entorno del proceso. El servidor escribe el protocolo en stdout y diagnósticos redactados en stderr.

| Variable | Uso |
| --- | --- |
| `PGHOST`, `PGPORT` | Instancia autorizada. Predeterminados `127.0.0.1` y `5432`. |
| `PGDATABASE`, `PGUSER` | Base y rol de diagnóstico. Ambos son obligatorios. |
| `PGPASSWORD` | Secreto del rol. Inyéctalo desde el entorno o gestor del cliente. |
| `PGSSLMODE` | `verify-full` por defecto. `disable` solo admite loopback o un socket Unix local. |
| `PGSSLROOTCERT` | Ruta de una CA PEM cuando la instancia usa una CA propia. |
| `MCP_PG_EXPANDED_STATS` | `1` activa métricas ampliadas cuando el rol ya tiene `pg_read_all_stats`. Por defecto la visibilidad es parcial. |

Crea un rol dedicado con `CONNECT` a la base y los permisos de catálogo disponibles en la instancia. Revisa también los permisos heredados y los otorgados a `PUBLIC`. El rol de diagnóstico debe carecer de privilegios de escritura y de lectura de datos de negocio. Evalúa `pg_read_all_stats` solo si necesitas ver estadísticas de otras sesiones. Las herramientas agregadas requieren `pg_stat_statements` en `public`. Con otra ubicación se informa que la instalación es incompatible. Las dos herramientas de consultas agregadas filtran por la base configurada y omiten texto SQL e identidad del usuario.

Los límites iniciales son 4 conexiones, 1 s de espera del pool, 5 s por sentencia SQL y 64 KiB para el resultado MCP serializado, excluido el sobre JSON-RPC. Cuando se recortan filas, el resultado lo indica. Las métricas acumuladas y las estimaciones conservan su significado estadístico.

## Demo local

En un entorno descartable con Docker Compose, configura `MCP_DEMO_ADMIN_PASSWORD` y `MCP_DEMO_ROLE_PASSWORD` con dos valores distintos y ejecuta:

```sh
docker compose up -d --wait
```

Usa `PGHOST=127.0.0.1`, `PGPORT=55432`, `PGDATABASE=demo`, `PGUSER=mcp_diagnostic` y `PGSSLMODE=disable`. El valor de `PGPASSWORD` corresponde al secreto del rol de la demo. El contenedor inicializa una tabla sintética y la extensión en una base nueva. Para detenerlo, ejecuta `docker compose down`.

## Validación

```sh
npm test
MCP_PG_TEST_PORT=55432 MCP_PG_TEST_ADMIN=demo_admin npm run test:integration
```

Las pruebas de integración usan exclusivamente loopback. En una instancia con autenticación por contraseña, exporta también `MCP_PG_TEST_ADMIN_PASSWORD` y `MCP_PG_TEST_ROLE_PASSWORD`. La cuenta de pruebas crea dos bases y un rol temporales. Usa una instancia descartable con `pg_stat_statements` precargada.

Consulta los [contratos de las 20 herramientas](docs/sprint-000.md) y la [evidencia del Sprint 001](docs/sprint-001.md).
