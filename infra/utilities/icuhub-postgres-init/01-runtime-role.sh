#!/bin/sh
set -eu

# PostgreSQL initializes icuhub_migration as POSTGRES_USER and database owner.
# The migration chain grants schema objects to icuhub_app; this bootstrap owns
# only runtime role authentication and database access.
case "${ICUHUB_APP_DB_PASSWORD:-}" in
    ''|*[!A-Za-z0-9._~-]*)
        echo "ICUHUB_APP_DB_PASSWORD must contain only URL-unreserved characters" >&2
        exit 1
        ;;
esac
case "${POSTGRES_PASSWORD:-}" in
    ''|*[!A-Za-z0-9._~-]*)
        echo "ICUHUB_MIGRATION_DB_PASSWORD must contain only URL-unreserved characters" >&2
        exit 1
        ;;
esac

psql --set=ON_ERROR_STOP=1 \
    --username "${POSTGRES_USER}" \
    --dbname "${POSTGRES_DB}" \
    --set=app_password="${ICUHUB_APP_DB_PASSWORD}" <<'SQL'
SELECT format('CREATE ROLE icuhub_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'icuhub_app')
\gexec
SELECT format('ALTER ROLE icuhub_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', :'app_password')
\gexec

REVOKE CONNECT ON DATABASE icuhub FROM PUBLIC;
GRANT CONNECT ON DATABASE icuhub TO icuhub_app;
SQL
