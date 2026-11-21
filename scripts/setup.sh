#!/bin/sh
# One-command setup: hooks, dev dependencies and tests. Safe to run again.
set -e
cd "$(dirname "$0")/.."
git config core.hooksPath .githooks
chmod +x .githooks/* 2>/dev/null || true
# Some tests need the dev dependencies (#382). From the lockfile; no install scripts run.
npm ci --include=dev --ignore-scripts
npm test
echo "Setup done."