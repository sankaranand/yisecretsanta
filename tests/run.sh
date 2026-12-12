#!/bin/bash
set -e
DIR=$(cd "$(dirname "$0")/.." && pwd)
cp "$DIR"/tests/*.sql "$DIR"/supabase/schema.sql /tmp/
for db in yitest yitest2 yitest3; do
  su postgres -c "dropdb --if-exists $db; createdb $db"
  su postgres -c "psql -q -v ON_ERROR_STOP=1 -d $db -f /tmp/supabase_stub.sql -f /tmp/schema.sql"
done
su postgres -c "psql -q -d yitest -f /tmp/test.sql" 2>&1
su postgres -c "psql -q -d yitest2 -f /tmp/test_couples_dropout.sql" 2>&1
su postgres -c "psql -q -d yitest3 -f /tmp/test_household_rsvp.sql" 2>&1
