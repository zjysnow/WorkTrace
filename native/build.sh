#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/native/build/WorkTraceBridge.app"
EXECUTABLE="$APP/Contents/MacOS/WorkTraceBridge"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "WorkTrace Bridge can only be built on macOS." >&2
  exit 1
fi

mkdir -p "$APP/Contents/MacOS"
cp "$ROOT/native/Info.plist" "$APP/Contents/Info.plist"
swiftc -parse-as-library -swift-version 5 -framework EventKit "$ROOT/native/WorkTraceBridge.swift" -o "$EXECUTABLE"
codesign --force --deep --sign - "$APP"

printf 'Built WorkTrace Bridge:\n%s\n' "$EXECUTABLE"
