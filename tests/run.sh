#!/bin/bash
set -e
DIR=$(cd "$(dirname "$0")/.." && pwd)
su postgres -c "dropdb --if-exists yitest; createdb yitest"
for r in anon authenticated service_role; do su postgres -c "psql -q -d yitest -c 'drop role if exists $r'" >/dev/null 2>&1 || true; done
cp "$DIR"/tests/*.sql "$DIR"/supabase/schema.sql /tmp/
su postgres -c "psql -q -v ON_ERROR_STOP=1 -d yitest -f /tmp/supabase_stub.sql -f /tmp/schema.sql" 
su postgres -c "psql -q -d yitest -f /tmp/test.sql" 2>&1
