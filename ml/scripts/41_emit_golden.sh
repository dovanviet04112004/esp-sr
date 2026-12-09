#!/usr/bin/env bash
# Emit every golden set of srpipe into contracts/golden/ (KEHOACH 3.14); extra arguments go to the emitter.
set -euo pipefail
cd "$(dirname "$0")/.."
uv run python -m srpipe.dsp.emit_golden "$@"
uv run python -m srpipe.lang.emit_golden "$@"
uv run python -m srpipe.tasks.command.kws.postproc.decide "$@"
uv run python -m srpipe.tasks.command.ctc.postproc.ctc_score "$@"
uv run python -m srpipe.tasks.command.rnnt.postproc.rnnt_search "$@"
uv run python -m srpipe.tasks.pitch.postproc.decode "$@"
uv run python -m srpipe.tasks.detect.postproc.decode "$@"
uv run python -m srpipe.tasks.detect.postproc.quality emit "$@"
uv run python -m srpipe.tasks.wake.postproc.smooth "$@"
uv run python -m srpipe.tasks.ns.gtcrn_mirror "$@"
uv run python -m srpipe.tasks.ns.ulunas_mirror "$@"
uv run python -m srpipe.dsp.nav.emit_golden "$@"
