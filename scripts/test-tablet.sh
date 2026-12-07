#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
for suite in NativeChecks WebKitStrokeTest; do
  # PencilKit uses the app identifier while constructing multi-stroke drawings.
  app="$test_dir/$suite.app/Contents"
  mkdir -p "$app/MacOS"
  plutil -create xml1 "$app/Info.plist"
  plutil -insert CFBundleIdentifier -string "io.github.mnink.tests.$suite" "$app/Info.plist"
  plutil -insert CFBundleExecutable -string "$suite" "$app/Info.plist"
  plutil -insert CFBundlePackageType -string APPL "$app/Info.plist"
  xcrun swiftc -swift-version 5 -O native/macos/TabletInput.swift native/macos/NativeHandwriting.swift native/macos/NativeDrawingPatch.swift native/macos/NativeStrokeIndex.swift native/macos/NativeMapTransfer.swift native/macos/NativePenPreview.swift native/macos/BridgeServer.swift \
    "native/macos/tests/$suite.swift" -o "$app/MacOS/$suite"
  "$app/MacOS/$suite"
done
