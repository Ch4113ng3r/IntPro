#!/bin/sh
# IntPro standalone launcher for macOS (no extension needed).
# Starts Google Chrome (or Microsoft Edge with INTPRO_BROWSER=edge) with its own IntPro profile and a
# local-only debugging port, then opens IntPro. If that IntPro browser is already running (macOS keeps
# apps running after their last window closes), it is reused.
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
EDGE_BIN="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
case "${INTPRO_BROWSER:-auto}" in
  edge) BIN="$EDGE_BIN"; NAME=edge ;;
  chrome) BIN="$CHROME_BIN"; NAME=chrome ;;
  *) if [ -x "$CHROME_BIN" ]; then BIN="$CHROME_BIN"; NAME=chrome; else BIN="$EDGE_BIN"; NAME=edge; fi ;;
esac
PROFILE="${INTPRO_PROFILE_DIR:-$HOME/Library/Application Support/IntPro/$NAME-profile}"
PORTFILE="$PROFILE/DevToolsActivePort"
[ -x "$BIN" ] || { echo "Browser not found at $BIN"; exit 1; }
mkdir -p "$PROFILE"

# Is an IntPro browser for this profile still running with its debugging port open? (checks 127.0.0.1 only)
alive() {
  [ -s "$PORTFILE" ] || return 1
  p="$(sed -n 1p "$PORTFILE")"
  curl -s -o /dev/null -m 2 --noproxy '*' "http://127.0.0.1:$p/json/version"
}
running() { pgrep -f -- "--user-data-dir=$PROFILE" >/dev/null 2>&1; }

if alive; then
  echo "IntPro browser is already running; opening the IntPro page in it."
else
  if running; then
    echo "An IntPro browser is running for this profile but its debugging port is not reachable."
    echo "Quit it (click it in the Dock, then press Cmd+Q) and run this launcher again."
    exit 1
  fi
  rm -f "$PORTFILE"
  # Port 0 = the browser picks a free port; it is bound to 127.0.0.1 only.
  # remote-allow-origins=null lets only local file pages (origin "null") open the connection, and they
  # still need the secret per-launch browser id from DevToolsActivePort.
  "$BIN" --user-data-dir="$PROFILE" --remote-debugging-port=0 --remote-allow-origins=null \
    --no-first-run --no-default-browser-check about:blank >/dev/null 2>&1 &
  i=0
  while [ -z "$(sed -n 2p "$PORTFILE" 2>/dev/null)" ]; do
    i=$((i+1))
    if [ $i -gt 100 ]; then
      echo "The browser did not open its debugging port."
      echo "If your organisation blocks remote debugging by policy, standalone mode cannot work here."
      exit 1
    fi
    sleep 0.2
  done
fi
PORT="$(sed -n 1p "$PORTFILE")"
WSPATH="$(sed -n 2p "$PORTFILE")"
"$BIN" --user-data-dir="$PROFILE" --new-window "file://$DIR/IntPro.html#ws=ws://127.0.0.1:$PORT$WSPATH" >/dev/null 2>&1 &
echo "IntPro started. Browse in that browser window; use the IntPro tab to inspect traffic."
