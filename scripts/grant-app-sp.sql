-- Grants the deployed app's service principal access to the knowledge-base schema `kb`.
--
-- Run as the owner of schema `kb` (the role that first started the app, e.g. your user
-- during local development). Re-run whenever tables are added to `kb` by another role.
--
-- 1. Find the service principal's client ID:
--      databricks apps get myfirstdb-lakebase-app -o json   # field: service_principal_client_id
-- 2. Run with psql, passing the client ID:
--      psql "<connection string>" -v sp=<service_principal_client_id> -f scripts/grant-app-sp.sql
--    Or, in the Lakebase SQL editor, replace :"sp" below with the quoted client ID,
--    e.g. "0a171c75-...".

GRANT USAGE ON SCHEMA kb TO :"sp";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA kb TO :"sp";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA kb TO :"sp";

-- Cover tables and sequences that the current role creates in `kb` later.
ALTER DEFAULT PRIVILEGES IN SCHEMA kb GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"sp";
ALTER DEFAULT PRIVILEGES IN SCHEMA kb GRANT USAGE, SELECT ON SEQUENCES TO :"sp";
