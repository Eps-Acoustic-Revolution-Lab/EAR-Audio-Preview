#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

node perf-audit/verify-guardrails.mjs
node perf-audit/run.mjs --rebuild --json perf-audit/results.json "$@"
