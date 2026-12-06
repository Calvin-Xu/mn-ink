#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
for suite in NativeChecks WebKitStrokeTest; do
  xcrun swiftc -swift-version 5 -O native/macos/TabletInput.swift native/macos/BridgeServer.swift \
    "native/macos/tests/$suite.swift" -o "$test_dir/$suite"
  "$test_dir/$suite"
done
