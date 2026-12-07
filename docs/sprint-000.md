# Sprint 000 — Discovery y arquitectura

**Estado** En revisión. Base Git autorizada y publicada. Implementación de Sprint 001 pendiente de aprobación.

## Propósito y alcance

MCP PostgreSQL ayudará a desarrolladores y operadores a diagnosticar instancias autorizadas mediante consultas predefinidas de solo lectura. El informe de transferencia conserva el compromiso de 20 herramientas y omite sus nombres y contratos. El catálogo exacto es un insumo de aceptación pendiente. Debe recuperarse antes de planificar las 20 tareas de implementación.

## Arquitectura candidata

El cliente MCP inicia un proceso stdio local. Un registro explícito asigna cada herramienta a un esquema de entrada y a una consulta fija. La capa PostgreSQL usa una conexión configurada por el operador y un pool limitado. Cada llamada aplica un plazo acotado, límite de resultados y traducción de errores. El servidor reserva stdout para el protocolo y usa stderr para diagnósticos redactados. El cierre del proceso libera el pool.

| Decisión propuesta | Justificación y validación requerida |
| --- | --- |
| Node.js 24, TypeScript estricto y ESM | Probar compilación y arranque stdio con una versión fijada del SDK MCP. La interfaz documentada para v2 se evaluará con el cliente de referencia antes de aprobarla. |
| `pg` y Zod | Vincular valores por parámetros y validar rangos de entrada. Las consultas y nombres de objetos controlados por el servidor se mantienen fijos. Verificar cancelación en el servidor antes de devolver al pool una conexión ocupada. |
| Rol dedicado, sin privilegios de escritura | Probar primero con el rol base. Obtener evidencia por consulta antes de considerar `pg_read_all_stats`. El rol más amplio `pg_monitor` requiere justificación. Excluir `pg_read_all_data`, credenciales de superusuario y texto de consultas del resultado inicial. |
| Límites de concurrencia, tiempo, filas y bytes | El límite de filas protege la salida, pero una agregación u ordenamiento puede recorrer muchas filas. Medir en pruebas representativas y comprobar plazos tanto en la cola del pool como en PostgreSQL. |
| Extensión opcional | Si `pg_stat_statements` falta o es inaccesible, devolver un estado de capacidad explícito. Su configuración y reinicio pertenecen al operador. |
| PostgreSQL 16, 17 y 18 como matriz candidata | Usar instancias de prueba y datos sintéticos. Registrar versión exacta, arquitectura y resultados antes de declarar compatibilidad. |

Fuentes oficiales consultadas para los contratos de [stdio](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio), [estadísticas de PostgreSQL](https://www.postgresql.org/docs/18/monitoring-stats.html) y [pg_stat_statements](https://www.postgresql.org/docs/18/pgstatstatements.html).

## Criterios propuestos para Sprint 001

| ID | Resultado requerido | Evidencia esperada |
| --- | --- | --- |
| AC-S001-01 | Registrar las 20 herramientas originales y conservar sus contratos. | Catálogo aprobado, resultado de `tools/list` y comparación completa. |
| AC-S001-02 | Ejecutar cada herramienta contra PostgreSQL real de prueba con el rol mínimo documentado. | Matriz por herramienta, versión probada, permisos, resultado y código de salida. |
| AC-S001-03 | Mantener lectura, límites y errores controlados ante entradas inválidas, espera, exceso de salida y extensión o permisos ausentes. | Pruebas unitarias y de integración, incluyendo recuperación del pool tras cancelar. |
| AC-S001-04 | Iniciar mediante stdio y poder reproducir una demo local con datos sintéticos. | Compilación, arranque, intercambio MCP y procedimiento reproducido. |

La revisión de arquitectura debe validar el riesgo propuesto, recuperar el catálogo original de 20 herramientas y aprobar o ajustar el stack y la matriz de pruebas. Los resultados de un gate de Discovery se aplican al trabajo documental. Sprint 001 requiere su evaluación de implementación y autorización correspondientes.

## Uso de SpecForge

Revisión `c2cb5fe63118ba3288159cb62acf6571e6b9a23d` y política DC-046 con SHA-256 `2f59fe24563a0bec06b7d4a264c74a97a8fca8ad1333e4704be27b9dd60add60`. El catálogo validado ofrece plantillas Python, React/Vite y un starter web externo. El servidor MCP stdio en TypeScript carece de generador compatible en esa revisión. Discovery usa entradas declarativas del proyecto y el CLI canónico. Bootstrap Apply queda pendiente de un mecanismo compatible.

Desde la rama de Discovery y con ese CLI instalado, ejecutar `specforge discover --input .specforge/discovery.json --profile .specforge/readiness-discovery.json --json`, `specforge manifest validate --input .specforge/manifest.json --json`, y para cada gate G0, G1 y G2 ejecutar `specforge readiness evaluate --gate G0 --profile .specforge/readiness-discovery.json --discovery .specforge/discovery.json --manifest .specforge/manifest.json --json` cambiando el gate. Recuperar continuidad con `specforge restore --json` y `specforge context-audit --json`.
