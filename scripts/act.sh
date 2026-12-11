#!/usr/bin/env bash
# Run the deploy workflow locally with act. The sync clones each project from
# its GitHub repository, exactly as in CI; only the Pages steps are skipped
# (act sets ACT). Needs docker and act.
#
# For private project repos, export DOCS_SOURCE_TOKEN first.
#
# Usage: scripts/act.sh [extra act args]
set -euo pipefail

cd "$(dirname "$0")/.."

exec act workflow_dispatch \
  -W .github/workflows/nextjs.yml \
  --job build \
  ${DOCS_SOURCE_TOKEN:+-s DOCS_SOURCE_TOKEN} \
  "$@"
