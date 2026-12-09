\set ON_ERROR_STOP on
\getenv diagnostic_password MCP_DEMO_ROLE_PASSWORD

CREATE EXTENSION pg_stat_statements;
CREATE ROLE mcp_diagnostic LOGIN PASSWORD :'diagnostic_password';
GRANT CONNECT ON DATABASE demo TO mcp_diagnostic;
CREATE TABLE public.demo_inventory (
    item_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label text NOT NULL
);
CREATE INDEX demo_inventory_label_idx ON public.demo_inventory (label);
INSERT INTO public.demo_inventory (label) VALUES ('sample A'), ('sample B');
