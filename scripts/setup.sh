#!/bin/sh
# One-command setup: hooks and tests. Safe to run again.
set -e
cd "$(dirname "$0")/.."
git config core.hooksPath .githooks
chmod +x .githooks/* 2>/dev/null || true
npm test
echo "Setup done."