#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MANIFEST="${APP_ROOT}/Cargo.toml"
export PATH="$HOME/.cargo/bin:$PATH"

MODE="all"
SINGLE_ISSUE=""
JSON_OUT=""
STRICT=0

usage() {
  cat <<'EOF'
Usage: repro-100.sh [OPTIONS]
  --all                 Run all 100 macOS monitor stress/repro probes (default)
  --issue MAC-XXX       Run a single issue probe (e.g. --issue MAC-035)
  --json <path>         Write structured JSON results to <path>
  --baseline <path>     Run all 100 probes in baseline mode and write JSON to <path>
  --after <path>        Run all 100 probes in strict verification mode and write JSON to <path>
  --strict              Exit non-zero if any probe still reproduces a bug
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --all)
      MODE="all"
      shift
      ;;
    --issue)
      MODE="single"
      SINGLE_ISSUE="${2:-}"
      if [[ -z "${SINGLE_ISSUE}" ]]; then
        echo "ERROR: --issue requires an ID like MAC-001" >&2
        exit 2
      fi
      shift 2
      ;;
    --json)
      JSON_OUT="${2:-}"
      if [[ -z "${JSON_OUT}" ]]; then
        echo "ERROR: --json requires an output path" >&2
        exit 2
      fi
      shift 2
      ;;
    --baseline)
      MODE="all"
      STRICT=0
      JSON_OUT="${2:-}"
      if [[ -z "${JSON_OUT}" ]]; then
        echo "ERROR: --baseline requires an output path" >&2
        exit 2
      fi
      shift 2
      ;;
    --after)
      MODE="all"
      STRICT=1
      JSON_OUT="${2:-}"
      if [[ -z "${JSON_OUT}" ]]; then
        echo "ERROR: --after requires an output path" >&2
        exit 2
      fi
      shift 2
      ;;
    --strict)
      STRICT=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: unknown argument '$1'" >&2
      usage >&2
      exit 2
      ;;
  esac
done

TMP_LOG="$(mktemp)"
trap 'rm -f "${TMP_LOG}"' EXIT

TEST_FILTER="run_all_100_repro_probes"
if [[ "${MODE}" == "single" ]]; then
  LOWER_PREFIX="$(echo "${SINGLE_ISSUE}" | tr '[:upper:]-' '[:lower:]_')"
  TEST_FILTER="${LOWER_PREFIX}_"
fi

set +e
EAR_REPRO_STRICT="${STRICT}" cargo test \
  --manifest-path "${MANIFEST}" \
  --release \
  --test repro_100 \
  "${TEST_FILTER}" \
  -- --nocapture >"${TMP_LOG}" 2>&1
CARGO_STATUS=$?
set -e

python3 - "${TMP_LOG}" "${JSON_OUT}" "${MODE}" "${SINGLE_ISSUE}" "${STRICT}" <<'PY'
import datetime
import json
import os
import sys

log_path, json_out, mode, single_issue, strict_flag = sys.argv[1:6]
probes = []
with open(log_path, "r", encoding="utf-8", errors="replace") as fh:
    for line in fh:
        idx = line.find("EAR_REPRO_JSON:")
        if idx != -1:
            raw = line[idx + len("EAR_REPRO_JSON:"):].strip()
            try:
                probes.append(json.loads(raw))
            except json.JSONDecodeError:
                pass

probes.sort(key=lambda item: item.get("id", ""))
total = len(probes)
reproduced = sum(1 for p in probes if not p.get("fixed", False))
fixed = sum(1 for p in probes if p.get("fixed", False))

payload = {
    "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "mode": "strict" if strict_flag == "1" else ("single" if mode == "single" else "baseline"),
    "filter": single_issue if mode == "single" else "ALL",
    "summary": {
        "total": total,
        "reproduced": reproduced,
        "fixed": fixed,
    },
    "results": probes,
}

if json_out:
    out_dir = os.path.dirname(os.path.abspath(json_out))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    with open(json_out, "w", encoding="utf-8") as out_fh:
        json.dump(payload, out_fh, indent=2)
        out_fh.write("\n")

print(f"EAR Monitor 100-Issue Repro Suite ({payload['mode']}): total={total} reproduced={reproduced} fixed={fixed}")
for p in probes:
    print(f"  [{p['status']:10s}] {p['id']} ({p['metric']}): {p['observed']}")
if json_out:
    print(f"Wrote JSON report: {json_out}")
PY

if [[ ${CARGO_STATUS} -ne 0 ]]; then
  echo "Repro suite exited with status ${CARGO_STATUS} (strict=${STRICT})." >&2
  exit ${CARGO_STATUS}
fi
