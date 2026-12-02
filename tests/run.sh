#!/bin/sh
# Runs a test script against a throwaway Chrome profile with a hard time limit.
# usage: tests/run.sh <script.mjs> [seconds]
DIR="$(cd "$(dirname "$0")" && pwd)"
PROFILE="${TMPDIR:-/tmp}/intpro-test-profile-$$"
export INTPRO_PROFILE="$PROFILE" INTPRO_EXT="$DIR/../extension"
node "$DIR/$1" & PID=$!
( sleep "${2:-90}"; kill $PID 2>/dev/null ) & WATCH=$!
wait $PID; CODE=$?
kill $WATCH 2>/dev/null
pkill -f "$PROFILE" 2>/dev/null
rm -rf "$PROFILE"
exit $CODE
