#!/bin/bash
# Run the local build, or update the matching installed bridge explicitly.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:-run}"
case "$mode" in
  run|--verify|--debug|--logs|--telemetry) ;;
  *) echo "usage: $0 [--verify|--debug|--logs|--telemetry]" >&2; exit 2 ;;
esac
name="MN Ink Tablet Bridge.app"
binary=MNInkTabletBridge
app="$PWD/dist/$name"
installed="$HOME/Applications/$name"
if [[ "${MNINK_UPDATE_INSTALLED:-0}" == 1 ]]; then
  app="$installed"
  test -d "$app" && test ! -L "$app" || exit 1
fi

stop_idle_bridge() {
  local pid
  pid=$(pgrep -x "$binary" || true)
  [[ -n "$pid" ]] || return 0
  if [[ "$(ps -p "$pid" -o command=)" != "$app/Contents/MacOS/$binary" ]]; then
    echo "Another bridge is running. Finish handwriting and quit it first." >&2
    exit 1
  fi
  if lsof -nP -a -p "$pid" -iTCP -sTCP:ESTABLISHED -t >/dev/null; then
    echo "Finish handwriting and close the MN Ink toolbar first." >&2
    exit 1
  fi
  kill -TERM "$pid"
  for _ in {1..50}; do
    if ! kill -0 "$pid" 2>/dev/null; then return 0; fi
    sleep 0.1
  done
  return 1
}

if [[ "$app" != "$installed" ]]; then stop_idle_bridge; fi
npm run build:tablet
codesign --verify --strict "dist/$name"
if [[ "$app" == "$installed" ]]; then
  codesign --verify --strict "$app"
  # Keep signing and Input Monitoring identity and the local pairing unchanged.
  identity() { codesign -dr - "$1" 2>&1 | grep '^designated'; }
  pairing() { plutil -extract MNInkBridgeToken raw "$1/Contents/Info.plist"; }
  [[ "$(identity "$app")" == "$(identity "dist/$name")" && -n "$(identity "$app")" ]]
  [[ "$(pairing "$app")" == "$(pairing "dist/$name")" && -n "$(pairing "$app")" ]]
  stage=$(mktemp -d "$HOME/Applications/.MNInkUpdate.XXXXXX")
  ditto "dist/$name" "$stage/new.app"
  codesign --verify --strict "$stage/new.app"
  stop_idle_bridge
  mv "$app" "$stage/previous"
  echo "Previous bridge retained at $stage/previous"
  if ! mv "$stage/new.app" "$app"; then
    mv "$stage/previous" "$app"
    /usr/bin/open -g "$app"
    exit 1
  fi
fi
/usr/bin/open -g "$app"
for _ in {1..50}; do
  pid=$(pgrep -x "$binary" || true)
  if [[ -n "$pid" ]] && [[ "$(ps -p "$pid" -o command=)" == "$app/Contents/MacOS/$binary" ]] &&
      lsof -nP -a -p "$pid" -iTCP:38965 -sTCP:LISTEN -t >/dev/null; then break; fi
  sleep 0.1
done
[[ -n "$pid" && "$(ps -p "$pid" -o command=)" == "$app/Contents/MacOS/$binary" ]]
lsof -nP -a -p "$pid" -iTCP:38965 -sTCP:LISTEN
case "$mode" in
  --debug) lldb -p "$pid" ;;
  --logs) /usr/bin/log stream --info --predicate 'process == "MNInkTabletBridge"' ;;
  --telemetry) /usr/bin/log stream --info --predicate 'subsystem == "io.github.calvin-xu.mnink.tabletbridge"' ;;
  --verify) codesign --verify --strict "$app" ;;
esac
