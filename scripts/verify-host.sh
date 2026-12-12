#!/usr/bin/env bash
set -euo pipefail
: "${1:?pass a Fabric checkout with dependencies installed}"
bun scripts/host-test.js "$1"
