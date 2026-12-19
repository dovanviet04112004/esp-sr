.DEFAULT_GOAL := help

# idf.py and the python that drives board B come from IDF's export.sh. In a terminal that has not sourced it, a goal
# that needs them runs make once more under it, about 5 s; IDF_LOADED stops a second round if export.sh fails.
IDF_EXPORT ?= $(HOME)/esp/esp-idf/export.sh
IDF_GOALS := ai-unit ai-unit-cores ai-unit-gtcrn ai-unit-ulunas ai-unit-ctc ai-unit-pitch ai-unit-rnnt ai-unit-speaker ai-unit-vad ai-unit-wake bench-board board-c-check bss calib-flash \
  capture-flash capture-radio-off-flash espsr-compare flash fw-bench fw-bench-flash fw-dev fw-prod listen-unit \
  models-flash monitor nvs-restore nvs-save parity-board product session session-plan storage-flash vision-flash \
  ai-unit-detect ai-kernels recovery recovery-flash signing-key release
ifneq ($(and $(filter $(IDF_GOALS),$(MAKECMDGOALS)),$(if $(IDF_LOADED)$(shell command -v idf.py),,no idf.py)),)
.PHONY: $(MAKECMDGOALS)
$(firstword $(MAKECMDGOALS)):
	@test -f "$(IDF_EXPORT)" || { echo "no $(IDF_EXPORT): point IDF_EXPORT at ESP-IDF's export.sh"; exit 1; }
	@echo "loading ESP-IDF for $(MAKECMDGOALS) ($(IDF_EXPORT))"
	@bash -c '. "$(IDF_EXPORT)" >/dev/null 2>&1 && exec "$(MAKE)" --no-print-directory IDF_LOADED=1 $(MAKECMDGOALS)'
ifneq ($(word 2,$(MAKECMDGOALS)),)
$(wordlist 2,$(words $(MAKECMDGOALS)),$(MAKECMDGOALS)):
	@:
endif
else

# Board B's CH340 stays with Windows, served to WSL over RFC 2217 by make board-attach (KEHOACH 2.1). It holds
# 921600 baud, as pytest-embedded flashes; esptool left alone writes a partition at 115200, ~11 KB/s. BOARD=C names
# board C, reached the same way through its separate CP2102, at the baud it has been flashed at.
BOARD_B_USB_ID := 1a86:7523
BOARD_C_USB_ID := 10c4:ea60
BOARD_USB_ID ?= $(if $(filter C,$(BOARD)),$(BOARD_C_USB_ID),$(BOARD_B_USB_ID))
BRIDGE_HOST ?= $(shell ip route show default 2>/dev/null | awk '{print $$3; exit}')
BRIDGE_TCP_PORT ?= 4011
PORT ?= rfc2217://$(BRIDGE_HOST):$(BRIDGE_TCP_PORT)?ign_set_control
FLASH_BAUD ?= $(if $(filter C,$(BOARD)),460800,921600)
# Every Python a goal on board B starts loads tools/board_link first: RFC 2217 read timeouts stay on this side.
BOARD_GOALS := $(IDF_GOALS) wifi wifi-point calib-write calib-shift
$(BOARD_GOALS): export PYTHONPATH := $(CURDIR)/tools/board_link$(if $(PYTHONPATH),:$(PYTHONPATH))
# idf.py takes its flash baud from here; on its command line -b would set the monitor's baud too.
$(BOARD_GOALS): export ESPBAUD := $(FLASH_BAUD)
# esptool writes an image only where its MD5 on board B differs (KEHOACH 2.1).
ONLY_CHANGED := --extra-args=--skip-flashed

# The ml environment: every ml/ target runs there, the CPU-only ones with no GPU visible. ONNX Runtime from 1.30 on
# reports its use to its maker unless told not to.
export ORT_DISABLE_TELEMETRY := 1
ML := cd ml && uv run
ML_CPU := cd ml && CUDA_VISIBLE_DEVICES= uv run

# The chip's partition table, as ml/configs/common/chip.yaml names it: the S31 fork sets its own (ADR-1003).
PARTITIONS_CSV ?= firmware/partitions.csv
# Firmware profiles (KEHOACH 4.5.8); the bench broker password rides in only when the builder holds it (KEHOACH 4.5.2).
SDKCONFIG_BASE := sdkconfig.defaults;sdkconfig.defaults.esp32s3;sdkconfig.afe
SECRETS := $(if $(wildcard firmware/sdkconfig.secrets),;sdkconfig.secrets)
IDF_DEV = idf.py -D SDKCONFIG_DEFAULTS="$(SDKCONFIG_BASE);sdkconfig.dev$(SECRETS)"
# MICS=1 builds the one-microphone board in a folder of its own, sdkconfig.mic1 last (ADR-0042, KEHOACH 4.5.8);
# BOARD=C builds board C the same way, sdkconfig.board_c last (KEHOACH 2.1).
# NS=gtcrn or NS=ulunas builds that ns net in, in a folder of its own, from a layer make writes there (KEHOACH 4.5.8).
NS_NETS := gtcrn ulunas
$(if $(NS),$(if $(filter $(NS),$(NS_NETS)),,$(error NS=$(NS) is none of $(NS_NETS))))
# VAD=silero or VAD=none does so for the vad net; on board C its layer turns the stream off with the net, whose PSRAM
# the stream gives up, and on again without it (KEHOACH 4.5.8, 6.6).
VAD_NETS := none silero
$(if $(VAD),$(if $(filter $(VAD),$(VAD_NETS)),,$(error VAD=$(VAD) is none of $(VAD_NETS))))
BENCH_BUILD := build_bench$(if $(filter 1,$(MICS)),_mic1)$(if $(filter C,$(BOARD)),_c)$(if $(NS),_ns$(NS))$(if $(VAD),_vad$(VAD))
BENCH_LAYER := $(if $(filter C,$(BOARD)),sdkconfig.board_c,$(if $(filter 1,$(MICS)),sdkconfig.mic1))
NS_LAYER := $(if $(NS),$(BENCH_BUILD)/sdkconfig.ns)
NS_LINE := $(if $(NS),CONFIG_AI_ENGINE_NS_BACKEND_$(shell echo $(NS) | tr a-z A-Z)=y)
VAD_LAYER := $(if $(VAD),$(BENCH_BUILD)/sdkconfig.vad)
VAD_LINES := $(if $(VAD),CONFIG_AI_ENGINE_VAD_BACKEND_$(shell echo $(VAD) | tr a-z A-Z)=y \
  $(if $(filter C,$(BOARD)),CONFIG_NET_STREAM_ENABLE=$(if $(filter none,$(VAD)),y,n)))
# The ns net the build carries, NS= or else the last choice of the chip defaults and the board's layer: its lock row
# goes in the image, none for none (KEHOACH 4.5.8, 6.3). The vad net the same way.
carried_net = $(filter-out none,$(or $(1),$(shell cat firmware/sdkconfig.defaults.esp32s3 \
  $(addprefix firmware/,$(BENCH_LAYER)) | sed -n 's/^CONFIG_AI_ENGINE_$(2)_BACKEND_\([A-Z]*\)=y$$/\1/p' | tail -1 | tr A-Z a-z)))
CARRIED_NS := $(call carried_net,$(NS),NS)
CARRIED_VAD := $(call carried_net,$(VAD),VAD)
IDF_BENCH = idf.py -B $(BENCH_BUILD) -D SDKCONFIG=$(BENCH_BUILD)/sdkconfig \
  -D SDKCONFIG_DEFAULTS="$(SDKCONFIG_BASE);sdkconfig.bench$(SECRETS)$(if $(BENCH_LAYER),;$(BENCH_LAYER))$(if $(NS),;$(NS_LAYER))$(if $(VAD),;$(VAD_LAYER))"
FW_DEFAULTS := firmware/sdkconfig.defaults firmware/sdkconfig.defaults.esp32s3 firmware/sdkconfig.afe \
               firmware/CMakeLists.txt $(wildcard firmware/sdkconfig.secrets) \
               $(wildcard firmware/components/*/Kconfig) firmware/main/Kconfig.projbuild
# idf.py only adds options a generated sdkconfig lacks, so one older than its defaults, their list or a Kconfig
# default is dropped.
fresh_sdkconfig = if [ -f $(1) ] && [ -n "$$(find $(2) -newer $(1))" ]; then rm $(1); echo "$(1) regenerated"; fi
# What a test app's sdkconfig is generated from: the bench profile, the app's own defaults, the components' Kconfig.
app_defaults = firmware/sdkconfig.defaults.esp32s3 firmware/sdkconfig.bench $(1)/sdkconfig.defaults $(1)/CMakeLists.txt \
  $(wildcard firmware/components/*/Kconfig)

# Test apps on board B, run by pytest-embedded from the app's folder.
BENCH_APP := firmware/test_apps/bench_afe
PARITY_APP := firmware/test_apps/parity
ESPSR_APP := firmware/test_apps/espsr_compare
CAPTURE_APP := firmware/test_apps/capture
BOARD_C_APP := firmware/test_apps/board_c
CALIB_APP := firmware/test_apps/calib
BSS_LIVE_APP := firmware/test_apps/bss_live
UNIT_APP := firmware/components/ai_engine/test_apps/unit
LISTEN_APP := firmware/components/svc_listen/test_apps/unit
ON_BOARD = --rootdir . --confcutdir $(CURDIR)/firmware --embedded-services esp,idf --target esp32s3 --port $(PORT) \
  -p no:cacheprovider
# Board C has no reset line, so esptool cannot reach a running app: pytest only reads its serial port.
ON_RUNNING_BOARD = --rootdir . --confcutdir . --embedded-services serial --port $(PORT) -p no:cacheprovider
UNIT_PARTITIONS := $(CURDIR)/firmware/test_apps/partitions_unit.csv
PARTTOOL = python $$IDF_PATH/components/partition_table/parttool.py --port $(PORT) --baud $(FLASH_BAUD) \
  --partition-table-file $(UNIT_PARTITIONS)
WRITE_PART = $(PARTTOOL) write_partition --partition-name
ERASE_PART = $(PARTTOOL) erase_partition --partition-name

##@ Help

.PHONY: help
help: ## List the targets by group
	@awk 'BEGIN {FS = ":.*## "} \
	  /^##@ / {printf "\n\033[1m%s\033[0m\n", substr($$0, 5)} \
	  /^[a-z0-9-]+:.*## / {printf "  \033[36m%-24s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

##@ Contracts and checks

.PHONY: gen check lint test ci-status
gen: ## Generate C headers, Python modules and TypeScript (backend/, frontend/) from contracts/
	python3 tools/gen_contracts.py

check: gen ## Regenerate and fail if the committed output drifted
	git diff --exit-code

lint: ## check_comments + check_layers + check_purity + ruff
	python3 tools/check_comments.py
	python3 tools/check_layers.py
	python3 tools/check_purity.py
	uvx ruff check tools $(wildcard ml) $(wildcard host)

test: ## Host-side tests for tools/, ml/ and host/
	python3 -m unittest discover -s tools/tests -t .
	@if [ -f ml/pyproject.toml ]; then cd ml && uv run pytest; fi
	@if [ -f host/pyproject.toml ]; then cd host && uv run pytest; fi

ci-status: ## Copy the GitHub Actions results of HEAD onto the same commit in Gitea
	python3 tools/ci_status.py --wait

##@ Golden and parity

HOST_BUILD := build/host
HOST_RUNS := dsp_spec/dsp_spec_host dsp_afe_host_off dsp_afe_host_on dsp_afe_host_product lang_vi/lang_vi_host \
             ai_engine/ai_engine_parity_host svc_vision/svc_vision_host dsp_nav/dsp_nav_host drv_gps/drv_gps_host \
             drv_ir/drv_ir_host drv_i2c/drv_i2c_host svc_journal/svc_journal_host bsp_board/bsp_board_host
# These check with assert, so they build without Release's NDEBUG.
HOST_DRIVERS := drv_gps drv_ir drv_i2c svc_journal bsp_board
# The judge imports pytest: the ml environment has it here, CI installs it and passes PARITY_PY=python.
PARITY_PY ?= $(if $(shell command -v uv 2>/dev/null),uv run --project ml python,python3)

.PHONY: golden parity-host parity-board
golden: ## Emit golden vectors into contracts/golden/
	cd ml && ./scripts/41_emit_golden.sh

parity-host: ## Every golden case through dsp_spec, dsp_afe (off, all on, the product's), lang_vi, ai_engine, svc_vision and dsp_nav on the host
	cd firmware/components/dsp_afe/test_apps/host && cmake -S . -B $(CURDIR)/$(HOST_BUILD) -DCMAKE_BUILD_TYPE=Release
	cd $(HOST_BUILD) && cmake --build . -j
	cd firmware/components/lang_vi/test_apps/host && cmake -S . -B $(CURDIR)/$(HOST_BUILD)/lang_vi -DCMAKE_BUILD_TYPE=Release
	cd $(HOST_BUILD)/lang_vi && cmake --build . -j
	cd firmware/components/ai_engine/test_apps/host && cmake -S . -B $(CURDIR)/$(HOST_BUILD)/ai_engine \
	  -DCMAKE_BUILD_TYPE=Release -DAI_ENGINE_HOST_PARITY_ONLY=ON
	cd $(HOST_BUILD)/ai_engine && cmake --build . -j
	cmake -S firmware/components/svc_vision/test_apps/host -B $(HOST_BUILD)/svc_vision -DCMAKE_BUILD_TYPE=Release
	cmake --build $(HOST_BUILD)/svc_vision -j
	cmake -S firmware/components/dsp_nav/test_apps/host -B $(HOST_BUILD)/dsp_nav -DCMAKE_BUILD_TYPE=Release
	cmake --build $(HOST_BUILD)/dsp_nav -j
	for driver in $(HOST_DRIVERS); do \
	  cmake -S firmware/components/$$driver/test_apps/host -B $(HOST_BUILD)/$$driver -DCMAKE_BUILD_TYPE=Debug && \
	  cmake --build $(HOST_BUILD)/$$driver -j || exit 1; \
	done
	@: > $(HOST_BUILD)/parity.log; for run in $(HOST_RUNS); do \
	  $(HOST_BUILD)/$$run contracts/golden >> $(HOST_BUILD)/parity.log || { tail -n 30 $(HOST_BUILD)/parity.log; exit 1; }; \
	done; grep -h "^HOST [0-9]* failure" $(HOST_BUILD)/parity.log
	$(PARITY_PY) $(PARITY_APP)/pytest_parity.py $(HOST_BUILD)/parity.log

parity-board: ## Every golden case on board B: the default chain build, then the build with the real modules on
	@$(call fresh_sdkconfig,$(PARITY_APP)/sdkconfig,$(call app_defaults,$(PARITY_APP)))
	@$(call fresh_sdkconfig,$(PARITY_APP)/build_modules/sdkconfig,$(call app_defaults,$(PARITY_APP)) firmware/sdkconfig.afe)
	cd $(PARITY_APP) && idf.py build
	cd $(PARITY_APP) && idf.py -B build_modules -D SDKCONFIG=build_modules/sdkconfig -D PARITY_PROFILE=modules build
	cd $(PARITY_APP) && pytest pytest_parity.py $(ON_BOARD) --build-dir build
	cd $(PARITY_APP) && pytest pytest_parity.py $(ON_BOARD) --build-dir build_modules

##@ Data: screening, spans, splits

.PHONY: screen screen-audit spans splits app-split extract-pilot extract-recut
screen: ## Measure every clip of every corpus once, then list what the rules reject (E11-T16, data_screen.md)
	$(ML) python -m srpipe.core.screen measure && uv run python -m srpipe.core.screen judge

import-screen: ## Screen a corpus imported on the web, raw/import/<name>, by its kind's rules: IMPORT=<name> KIND=SPEECH|NOISE|RIR
	$(ML) python -m srpipe.core.screen import $(IMPORT) --kind $(KIND)

screen-audit: screen ## Hear clips in bins of each speech measure through PhoWhisper, to place the rules (data_screen.md)
	$(ML) python -m srpipe.core.screen audit

spans: ## Cut a corpus's long rows at word bounds into training spans, aligner in Docker: NAME=vimd (KEHOACH 1.2)
	$(ML) python -m srpipe.core.spans $(NAME)

splits: screen ## Cut the wake and command splits from screened clips into ml/data/splits (KEHOACH 1.3)
	$(ML) python -m srpipe.tasks.wake.data split && uv run python -m srpipe.tasks.command.ctc.data

app-split: ## Cut and check the split of a dataset the web froze, as a worker copied it to raw/app: DATASET=<name>_v<N> (KEHOACH 10.9)
	@test -n "$(DATASET)" || { echo "DATASET=<name>_v<N> of a dataset the web froze"; exit 1; }
	$(ML) python -m srpipe.core.splits $(DATASET)

server-data: ## List what configs/common/server.yaml reads; SEND=1 rsyncs it to SRPIPE_SERVER_DATA and SRPIPE_SERVER_ARTIFACTS [DRY=1] (KEHOACH 4.4.2)
	$(ML) python -m srpipe.scenes.inputs $(if $(SEND),--send) $(if $(DRY),--dry-run)

extract-pilot: ## Fetch, cut and copy a sample of every hf_extract phrase to cache/listen/hf_extract, before the whole run
	$(ML) python -m srpipe.core.extract hf_extract fetch --pilot
	$(ML) python -m srpipe.core.extract hf_extract cut
	$(ML) python -m srpipe.core.extract hf_extract listen

extract-recut: ## Cut hf_extract's sentences on disk again under the current rule, then copy samples to listen to
	$(ML) python -m srpipe.core.extract hf_extract recut
	$(ML) python -m srpipe.core.extract hf_extract listen

##@ Front end on simulated scenes (docs/measurements/afe, pitch.md)

.PHONY: eval-vad eval-agc eval-ns eval-doa eval-pitch
eval-vad: ## Score vad against a bare energy threshold on labelled VIVOS test scenes
	$(ML) python -m srpipe.scenes.vad --workers 16

eval-agc: ## Score agc on VIVOS scenes at input levels -50 .. -10 dBFS through vad and agc
	$(ML) python -m srpipe.scenes.agc --workers 16

eval-ns: ## Score the ns floor on VIVOS scenes: noise and speech lost, SNR gained
	$(ML) python -m srpipe.scenes.ns --workers 16

eval-doa: ## Score doa on the labelled standard scenes by band, condition and region
	$(ML) python -m srpipe.scenes.spatial doa --workers 16

eval-bss: ## Score bss on board B's talkers and the standard scenes' talkers in turns, by RT60 and side (E8-T3)
	$(ML) python -m srpipe.scenes.spatial bss --workers 16

eval-pitch: ## Measure the pitch mirror against Kaldi itself on VIVOS test, on the CPU
	$(ML_CPU) python -m srpipe.metrics.pitch

##@ Speaker verification survey on the PC (KEHOACH 3.17, E11-T24)

.PHONY: eval-speaker
# The owner's command windows of Gate 3 and the command split's test speakers through the board simulation, every
# extractor of configs/scenes/speaker.yaml through its uv project under ml/spk_ref; embeddings stay in cache (KEHOACH 1.4).
eval-speaker: ## EER of the pretrained extractors, and the owner's windows kept at 1% of impostors passing
	$(ML) --extra train python -m srpipe.scenes.speaker

.PHONY: eval-speaker-notes
eval-speaker-notes: ## Long notes against passage voiceprints on VIVOS test, the server path's threshold (KEHOACH 10.18)
	$(ML) --extra train python -m srpipe.scenes.speaker --notes

.PHONY: speaker-onnx
# The extractor of tts.yaml speaker_service as ONNX under the data root's cache, written only once its embedding
# matches torch on VIVOS test speech; make speech-up puts it in the speaker image (KEHOACH 10.18).
speaker-onnx: ## Export the speaker service's extractor to ONNX, checked against torch (KEHOACH 10.18)
	$(ML) --extra train python -m srpipe.scenes.speaker --onnx

##@ Speaker: chip path, as command_ctc goes (KEHOACH 3.17, E11-T25)

SPEAKER_QUANT = $(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.speaker.quant

.PHONY: speaker-import speaker-ptq speaker-int16 speaker-timing speaker-same-int8 speaker-deploy speaker-use \
  speaker-music speed
speaker-import: ## Import a pretrained ReDimNet2 of the survey as a run into ml/artifacts/speaker/runs: [EXTRACTOR=redimnet2_b0] (E11-T35)
	$(SPEAKER_QUANT) import $(if $(EXTRACTOR),--extractor $(EXTRACTOR))

# Each calibration of configs/models/speaker.yaml quantises for tens of minutes on the CPU: run it in tmux. WORKERS
# simulate the impostors' sessions, about 0.5 GB each.
speaker-ptq: ## Rungs 1 and 2: each calibration beside float on the survey's material, into <run>/int8/: RUN=<run> [WORKERS=8] [CALIB="mse kl"]
	$(SPEAKER_QUANT) ptq $(RUN) $(if $(WORKERS),--workers $(WORKERS)) $(if $(CALIB),--calibrations $(CALIB))

speaker-int16: ## Rung 3: the operations ESP-PPQ ranks worst at 16 bits, on speaker-ptq's best calibration: RUN=<run> [WORKERS=8]
	$(SPEAKER_QUANT) int16 $(RUN) $(if $(WORKERS),--workers $(WORKERS))

speaker-timing: ## Step 2.1 of KEHOACH 3.14's procedure: the timing row into <run>/int8/timing/: RUN=<run> [WORKERS=8]
	$(SPEAKER_QUANT) timing $(RUN) $(if $(WORKERS),--workers $(WORKERS))

speaker-same-int8: ## Step 2.4: b0 as quant.py builds it now and at AGAINST, quantised alike, same integers: RUN=<run> [AGAINST=HEAD] [CALIB=kl]
	$(SPEAKER_QUANT) same-int8 $(RUN) --against $(or $(AGAINST),HEAD) $(if $(CALIB),--calibration $(CALIB)) \
	  $(if $(WORKERS),--workers $(WORKERS))

# The survey's material, four conditions of it, through WORKERS processes of the int8 simulation: run it in tmux. The
# deploy stays in <run>/int8/<row>/deploy/, where speaker-use finds it.
speaker-deploy: ## Lock a ladder row into firmware/models/speaker with its threshold set on the chip's path: RUN=<run> ROW=<row> [WORKERS=6] (E11-T26)
	$(SPEAKER_QUANT) deploy $(RUN) --row $(ROW) $(if $(WORKERS),--workers $(WORKERS))

speaker-use: ## Put a kept deploy, a variant of configs/models/speaker.yaml, into firmware/models/speaker and the lock: SPEAKER=b0|b3 (ADR-0028)
	$(SPEAKER_QUANT) use $(SPEAKER)

# The survey's material quiet and at each music level, all through the chip's path: about four deploys' work, run it
# in tmux.
speaker-music: ## The locked row with music in the room: owner kept, strangers passing, into <run>/int8/<row>/music.yaml: RUN=<run> [WORKERS=6] (E11-T33)
	$(SPEAKER_QUANT) music $(RUN) $(if $(WORKERS),--workers $(WORKERS))

SPEED_LOG_speaker = $(UNIT_APP)/$(SPEAKER_BUILD)/unit.log
SPEED_ESPDL_speaker = ml/$(RUN)/int8/timing/speaker.espdl

# Phase 2 of KEHOACH 3.14's procedure in one chain, stopping at the first step that fails; source IDF's export.sh first,
# the board runs in it. A branch joins with <branch>-timing, <branch>-same-int8, ai-unit-<branch> and SPEED_LOG_<branch>.
speed: ## Same integers, timing row, board probe, profile report: BRANCH=<branch> RUN=<run> [AGAINST=HEAD] (E11-T30)
	$(MAKE) $(BRANCH)-same-int8 RUN=$(RUN) AGAINST=$(or $(AGAINST),HEAD)
	$(MAKE) $(BRANCH)-timing RUN=$(RUN)
	$(MAKE) ai-unit-$(BRANCH) RUN=$(RUN) ROW=timing
	$(MAKE) ai-profile LOG=$(SPEED_LOG_$(BRANCH)) ESPDL=$(SPEED_ESPDL_$(BRANCH))

##@ Pitch: SwiftF0 on the chip (KEHOACH 3.11)

PITCH_QUANT = $(ML_CPU) --extra train --extra espdl --extra swiftf0 python -m srpipe.tasks.pitch.quant
.PHONY: pitch-import pitch-ptq pitch-rebuild pitch-timing pitch-same-int8
pitch-import: ## swift-f0's pinned model.onnx as a run under ml/artifacts/pitch/runs, its rewrite held to swift-f0
	$(PITCH_QUANT) import

pitch-ptq: ## Rung 2: each calibration of configs/models/pitch.yaml against float into <run>/int8/: RUN=<run>
	$(PITCH_QUANT) ptq $(RUN)

pitch-rebuild: ## Files of the command build simulated afresh on a row's pitch, into processed/command/<build>_resim_<row>[_stream]: RUN=<run> ROW=<row>|float [FILES=val] [WORKERS=6] [STREAM=1]
	$(PITCH_QUANT) rebuild $(RUN) --row $(ROW) $(if $(FILES),--files $(FILES)) $(if $(WORKERS),--workers $(WORKERS)) \
	  $(if $(STREAM),--stream)

pitch-deploy: ## A row of the pitch ladder into firmware/models/pitch and models.lock.json, streaming deploy.step_frames a call: RUN=<run> ROW=<row> (E11-T37)
	$(PITCH_QUANT) deploy $(RUN) --row $(ROW)

pitch-timing: ## Step 2.1 of KEHOACH 3.14's procedure: the timing row into <run>/int8/timing/: RUN=<run>
	$(PITCH_QUANT) timing $(RUN)

pitch-same-int8: ## Step 2.4: model.py's network now and at AGAINST, quantised alike, same integers: RUN=<run> [AGAINST=HEAD] [CALIB=kl]
	$(PITCH_QUANT) same-int8 $(RUN) --against $(or $(AGAINST),HEAD) $(if $(CALIB),--calibration $(CALIB))

SPEED_LOG_pitch = $(UNIT_APP)/build_pitch/unit.log
SPEED_ESPDL_pitch = ml/$(RUN)/int8/timing/pitch.espdl
SPEED_LOG_vad = $(UNIT_APP)/build_vad/unit.log
SPEED_ESPDL_vad = ml/$(RUN)/int8/timing/vad.espdl

##@ Vad: Silero VAD on the chip (KEHOACH 3.10)

VAD_QUANT = $(ML_CPU) --extra train --extra espdl --extra silero python -m srpipe.tasks.vad.quant
.PHONY: vad-import vad-ptq vad-mixed vad-confirm vad-timing vad-same-int8
vad-import: ## silero-vad's pinned 16 kHz ONNX as a run under ml/artifacts/vad/runs, front end and rewrite held to onnxruntime
	$(VAD_QUANT) import

vad-ptq: ## Rung 2: each calibration of configs/models/vad.yaml against float into <run>/int8/<input>/: RUN=<run> [INPUT=pre_agc|post_agc] [CALIBS="<calibration> ..."] [WORKERS=4]
	$(VAD_QUANT) ptq $(RUN) $(if $(INPUT),--input $(INPUT)) $(if $(CALIBS),--calibrations $(CALIBS)) \
	  $(if $(WORKERS),--workers $(WORKERS))

vad-mixed: ## Rung 3 on one calibration's graph: int16 on its worst ops, named int16 rows, table steps, W8A16 rows: RUN=<run> CALIB=<calibration> [KINDS="tops int16 luts w8a16"] [INPUT=] [WORKERS=4]
	$(VAD_QUANT) mixed $(RUN) --calibration $(CALIB) $(if $(KINDS),--kinds $(KINDS)) $(if $(INPUT),--input $(INPUT)) \
	  $(if $(WORKERS),--workers $(WORKERS))

vad-confirm: ## Rows of the vad ladder held to float on quant.confirm_sessions val sessions: RUN=<run> ROWS="<row> ..." [INPUT=] [WORKERS=4]
	$(VAD_QUANT) confirm $(RUN) --rows $(ROWS) $(if $(INPUT),--input $(INPUT)) $(if $(WORKERS),--workers $(WORKERS))

vad-deploy: ## A row confirm.yaml passes into firmware/models/vad_silero and models.lock.json, with the front end's window: RUN=<run> ROW=<row> (E9-T14)
	$(VAD_QUANT) deploy $(RUN) --row $(ROW)

vad-timing: ## Step 2.1 of KEHOACH 3.14's procedure: the timing row into <run>/int8/timing/: RUN=<run> [WORKERS=4]
	$(VAD_QUANT) timing $(RUN) $(if $(WORKERS),--workers $(WORKERS))

vad-same-int8: ## Step 2.4: model.py's network now and at AGAINST, quantised alike, same integers: RUN=<run> [AGAINST=HEAD] [CALIB=kl]
	$(VAD_QUANT) same-int8 $(RUN) --against $(or $(AGAINST),HEAD) $(if $(CALIB),--calibration $(CALIB))

##@ Subtitles: marks, capitals and cue ends of the asr service (KEHOACH 3.21)

PUNCT = $(ML_CPU) --extra train python -m srpipe.tasks.punct
.PHONY: punct-init punct-split punct-heard punct-train punct-export
punct-init: ## The pinned starting weights and WordPiece table into cache/punct, checked by sha256 (network, once)
	$(PUNCT).data init

punct-split: ## Both splits of data/splits/punct: TED's marked lines with compounds, then people's cues, into processed/punct [SET=]
	$(PUNCT).data split $(foreach s,$(SET),--set $(s))
	$(PUNCT).human_cues $(foreach s,$(SET),--set $(s))

punct-heard: ## Marked and long speech heard by the asr service's recogniser, beside people's cues: what silences say [SET=]
	$(ML_CPU) --extra train --with "$$(grep -oP '^  runtime: \K\S+' configs/common/tts.yaml)" \
	  python -m srpipe.tasks.punct.heard $(foreach s,$(SET),--set $(s))

punct-train: ## Train the punctuation net on both corpora on the GPU into ml/artifacts/punct/runs [SET="key=value ..."]
	$(ML) --extra train python -m srpipe.tasks.punct.train $(foreach s,$(SET),--set $(s))

punct-export: ## The run as int8 ONNX held to its float on test, beside the pieces and compounds, for the asr service: RUN=<run>
	$(ML_CPU) --extra train --extra subtitle python -m srpipe.tasks.punct.export $(RUN)

##@ Detect: YOLO26 from a server's package (KEHOACH 3.18)

DETECT = $(ML) --extra train --extra espdl --extra detect python -m srpipe.tasks.detect
.PHONY: detect-coco detect-coco-broken detect-import detect-ptq detect-eval detect-deploy
detect-coco: ## The COCO 2017 test package from raw/vision/coco2017 into interim/detect (E15-T3)
	$(DETECT).data coco

detect-coco-broken: ## The test package with every label on the wrong class, the mAP gate's negative control
	$(DETECT).data coco-broken

detect-import: ## A package as a run under ml/artifacts/detect/runs: splits locked, model.pt to ONNX held to it [SET="key=value ..."]
	$(DETECT).quant import $(foreach s,$(SET),--set $(s))

# Calibration and TQT on the GPU for tens of minutes, TQT's cache in RAM: run it in tmux, nothing heavy beside it.
detect-ptq: ## Espressif's YOLO26 recipe into <run>/int8/{graph.native, model.espdl}: RUN=<run>
	$(DETECT).quant ptq $(RUN)

detect-eval: ## mAP50-95 of float and int8 on a split, into <run>/int8/map_<split>.yaml: RUN=<run> [SPLIT=val|test] [LIMIT=N]
	$(DETECT).eval $(RUN) --split $(or $(SPLIT),val) $(if $(LIMIT),--limit $(LIMIT))

detect-deploy: ## A run that passed the val gate into firmware/models/detect and the lock's detect row: RUN=<run>
	$(DETECT).quant deploy $(RUN)

VISION_DIR = $(CURDIR)/ml/artifacts/vision
VISION_TOOL = python -m esptool --chip esp32s3 --port "$(PORT)" --baud $(FLASH_BAUD)
# The header sector is erased first and written last, after the .espdl: a cut midway leaves no header (KEHOACH 6.3).
vision-flash: ## Pack the lock's detect row into the vision image and write it to board B's vision_0, header last
	$(DETECT).pack $(VISION_DIR)
	off=$$($(PRODUCT_PARTS) get_partition_info --partition-name vision_0 --info offset); \
	head=$$(stat -c %s $(VISION_DIR)/vision.header.bin); \
	$(VISION_TOOL) --after no-reset erase-region $$off $$head && \
	$(VISION_TOOL) --after no-reset write-flash --skip-flashed $$(printf '0x%x' $$((off + head))) \
	  $(VISION_DIR)/vision.espdl.bin && \
	$(VISION_TOOL) --after $(or $(AFTER),hard-reset) write-flash $$off $(VISION_DIR)/vision.header.bin

##@ Wake

.PHONY: wake-features wake-join wake-train wake-ptq wake-deploy wake-noise-split wake-noise-pilot wake-noise wake-board eval-tts wake-synth
wake-features: ## Run each file of the wake split through the board simulation into processed/wake [SET="key=value ..."] (E4-T8)
	$(ML) --extra praat python -m srpipe.tasks.wake.data simulate $(foreach s,$(SET),--set $(s))

wake-join: ## Derive the wake split SPLIT_AS=<split>+<code> from its split and the web datasets APP=<name>_v<N>:<sha256>,... flagged for its word (KEHOACH 10.9)
	@test -n "$(APP)" -a -n "$(SPLIT_AS)" || { echo "APP=<name>_v<N>:<manifest sha256>,... SPLIT_AS=<split>+<code>, as the web snapshots them"; exit 1; }
	$(ML) python -m srpipe.tasks.wake.data join --app "$(APP)" --as "$(SPLIT_AS)" $(foreach s,$(SET),--set $(s))

wake-train: ## Train the wake TCN on processed/wake/<split> on the GPU into ml/artifacts/wake/runs [SET="key=value ..."] (E11-T11)
	$(ML) --extra train python -m srpipe.tasks.wake.train $(foreach s,$(SET),--set $(s))

WAKE_QUANT = $(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.wake.quant
wake-ptq: ## Rung 2 of the wake TCN, each calibration scored as the chip scores, into <run>/int8: RUN=<run> [CALIBRATIONS="kl ..."] (E11-T11)
	$(WAKE_QUANT) ptq $(RUN) $(if $(CALIBRATIONS),--calibrations $(CALIBRATIONS))

wake-deploy: ## Lock a ladder row of the wake, its threshold and smoothing, into firmware/models/wake: RUN=<run> ROW=<row> (E11-T11)
	$(WAKE_QUANT) deploy $(RUN) --row $(ROW)

wake-noise-split: ## Give the household noise clips of wake.yaml's noise block roles by source recording into data/splits/wake (E11-T56)
	$(ML) python -m srpipe.tasks.wake.data noise-split

wake-noise-pilot: ## Write some clips of each new noise pool to hear into cache/listen/wake_<split>/ (E11-T60)
	$(ML) python -m srpipe.tasks.wake.data noise-pilot

wake-noise: ## False accepts of a wake row on household noise alone, as the chip scores: RUN=<run> ROW=<row> [TH=<permille>] (E11-T55)
	$(WAKE_QUANT) noise $(RUN) --row $(ROW) $(if $(TH),--threshold $(TH))

wake-board: ## Score a wake row as the chip does on the board sessions the run did not learn: RUN=<run> ROW=<row> [TH=<permille>] (KEHOACH 1.3)
	$(WAKE_QUANT) board $(RUN) --row $(ROW) $(if $(TH),--threshold $(TH))

eval-tts: screen ## Compare the desktop TTS engines on the wake word, heard back by PhoWhisper (tts_engines.md)
	$(ML) python -m srpipe.tasks.wake.synth pilot

wake-synth: screen ## Synthesise the wake positives and near misses, keep what the checker allows (E11-T7)
	$(ML) python -m srpipe.tasks.wake.synth positives && uv run python -m srpipe.tasks.wake.synth negatives \
	  && uv run python -m srpipe.tasks.wake.synth select

##@ Command: synthesis

.PHONY: command-synth-pilot command-synth command-synth-make command-synth-voices command-synth-core
command-synth-pilot: screen ## Synthesise a few command clips and near misses to hear before the overnight run (E11-T7)
	$(ML) python -m srpipe.tasks.command.synth pilot

command-synth: screen ## Synthesise the command clips, near misses and halves, keep what the checker allows (E11-T7)
	$(ML) python -m srpipe.tasks.command.synth positives && uv run python -m srpipe.tasks.command.synth negatives \
	  && uv run python -m srpipe.tasks.command.synth select

command-synth-make: screen ## Make the command clips and near misses without the checker; command-synth hears them later
	$(ML) python -m srpipe.tasks.command.synth positives --make-only \
	  && uv run python -m srpipe.tasks.command.synth negatives --make-only

# The asr service's sherpa-onnx beside the ml environment, as punct-heard runs it (KEHOACH 3.12).
command-synth-voices: screen ## Screen OmniVoice's presets on a few core phrases, heard by the asr service's 30M (E16-T83)
	$(ML) --with "$$(grep -oP '^  runtime: \K\S+' configs/common/tts.yaml)" python -m srpipe.tasks.command.synth voices

command-synth-core: screen ## Read the core phrases in the kept presets and clone voices; keep what the 30M hears exactly (E16-T83)
	$(ML) --with "$$(grep -oP '^  runtime: \K\S+' configs/common/tts.yaml)" python -m srpipe.tasks.command.synth core

##@ Command: kws track (E11-T17)

.PHONY: kws-split kws-features kws-train
kws-split: screen ## Cut command_kws/v1 from the command TTS, real clips, ordinary speech and noise into ml/data/splits
	$(ML) python -m srpipe.tasks.command.kws.data split

kws-features: ## Run each file of command_kws/v1 through the board simulation with pitch into processed/command_kws
	$(ML) python -m srpipe.tasks.command.kws.data simulate

kws-train: ## Train the kws DS-CNN on processed/command_kws on the GPU into ml/artifacts/command_kws/runs
	$(ML) --extra train python -m srpipe.tasks.command.kws.train

##@ Command: ctc track (E11-T12, E11-T23)

.PHONY: ctc-core-split ctc-features ctc-join ctc-train ctc-watch ctc-tone-flip
ctc-core-split: ## Grow the command split split.version from split.core.base by the core phrases: TTS, the owner's recordings, freed clips [SET="split.version=v10 ..."] (E16-T83)
	$(ML) python -m srpipe.tasks.command.ctc.data core $(foreach s,$(SET),--set $(s))

# Simulates the split with pitch into processed/command, then cuts the board sessions with Gate 3's code, which needs
# torch; Ctrl-C pauses at once, and run again it goes on from the finished shards.
ctc-features: ## Run each file of the command split through the board simulation with pitch into processed/command [SET="key=value ..."]
	$(ML_CPU) --extra train --extra espdl --extra swiftf0 python -m srpipe.tasks.command.ctc.data simulate $(foreach s,$(SET),--set $(s))

ctc-join: ## Derive the command split SPLIT_AS=<version>+<code> from its version and the web datasets APP=<name>_v<N>:<sha256>,... flagged for commands (KEHOACH 10.9)
	@test -n "$(APP)" -a -n "$(SPLIT_AS)" || { echo "APP=<name>_v<N>:<manifest sha256>,... SPLIT_AS=<version>+<code>, as the web snapshots them"; exit 1; }
	$(ML) python -m srpipe.tasks.command.ctc.data join --app "$(APP)" --as "$(SPLIT_AS)" $(foreach s,$(SET),--set $(s))

# SET overrides command_ctc.yaml, such as train.init.
ctc-train: ## Train the ctc net on the GPU into ml/artifacts/command_ctc/runs [RESUME=<run>] [SET="key=value ..."]
	$(ML) --extra train python -m srpipe.tasks.command.ctc.train $(if $(RESUME),--resume $(RESUME)) $(foreach s,$(SET),--set $(s))

# Gate 3 on each checkpoint and the owner check on every second; run again it goes on from the last entry.
ctc-watch: ## Score each checkpoint of a ctc run as its training writes it, into <run>/watch.yaml: RUN=<run>
	$(ML_CPU) --extra train --extra swiftf0 --extra praat python -m srpipe.tasks.command.ctc.watch $(RUN)

# val moves a checked sắc or nặng syllable of val onto the other tone by Praat, formants kept, its session simulated
# again; owner moves the first word of the owner's bật / tắt sessions; places reads tone right at the first and later
# syllables, pitch held or not. val and owner need Docker for the aligner. STEPS scores those checkpoints with owner or
# places; KALDI=1 hears through the board's Kaldi pitch.
ctc-tone-flip: ## The tone checks of KEHOACH 3.11 into <run>/tone_flip_<check>.yaml: CHECK=val|owner|places|gate RUN=<run> [STEPS=2000,4000] [KALDI=1] [BUILD=v8_pitch_kl] [PITCH_RUN=<pitch run> PITCH_ROW=kl [PITCH_STREAM=1]]
	$(ML_CPU) --extra train --extra espdl --extra swiftf0 --extra praat python -m srpipe.tasks.command.ctc.tone_flip $(or $(CHECK),val) $(RUN) $(if $(STEPS),--steps $(STEPS)) $(if $(KALDI),--kaldi-pitch) \
	  $(if $(BUILD),--build $(BUILD)) $(if $(PITCH_ROW),--pitch-row $(PITCH_RUN) $(PITCH_ROW)) $(if $(PITCH_STREAM),--pitch-stream)

##@ Command: ctc int8 ladder (KEHOACH 3.14)

# CONTRACT=<build> hears a run on the contract's pitch, its sentences from that build of the run's split, KALDI=1 on
# Kaldi's as the board ran it until 29/10, and HOLD folds a pitch dim at its train mean; each ladder step then writes
# into <run>/int8_contract_<build>/ or <run>/int8_kaldi_<hold>/.
CTC_HEARD = $(if $(CONTRACT),--contract-pitch $(CONTRACT)) $(if $(KALDI),--kaldi-pitch) $(if $(HOLD),--hold $(HOLD))
CTC_QUANT = $(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.command.ctc.quant

.PHONY: ctc-ptq ctc-int16 ctc-qat ctc-thresholds ctc-deploy ctc-timing ctc-same-int8
ctc-ptq: ## Rungs 1 and 2: each calibration beside float: RUN=<run> [CONTRACT=<build> | KALDI=1] [HOLD=voicing|f0|pitch] (E11-T12)
	$(CTC_QUANT) ptq $(RUN) $(CTC_HEARD)

ctc-int16: ## Rung 3: the convolutions ESP-PPQ ranks worst at 16 bits, on ctc-ptq's best: RUN=<run> [CONTRACT=<build> | KALDI=1] [HOLD=]
	$(CTC_QUANT) int16 $(RUN) $(CTC_HEARD)

ctc-qat: ## Rung 4: QAT on the GPU from ctc-ptq's best calibration: RUN=<run> [CONTRACT=<build> | KALDI=1] [HOLD=] (E11-T12)
	$(ML) --extra train --extra espdl python -m srpipe.tasks.command.ctc.quant qat $(RUN) $(CTC_HEARD)

ctc-thresholds: ## Choose delta1..3 of a ladder row on val_commands and val, as the chip decides: RUN=<run> ROW=<row> (E11-T13)
	$(CTC_QUANT) thresholds $(RUN) --row $(ROW) $(CTC_HEARD)

ctc-deploy: ## Export a ladder row and its thresholds into firmware/models/command and lock them: RUN=<run> ROW=<row> (E11-T19)
	$(CTC_QUANT) deploy $(RUN) --row $(ROW) $(CTC_HEARD)

ctc-timing: ## Step 2.1 of KEHOACH 3.14's procedure: the timing row beside the ladder's rows: RUN=<run> [CONTRACT=<build> | KALDI=1] [HOLD=]
	$(CTC_QUANT) timing $(RUN) $(CTC_HEARD)

ctc-same-int8: ## Step 2.4: the net as quant.py hears it now and at AGAINST, same integers: RUN=<run> [AGAINST=HEAD] [CALIB=] [CONTRACT=<build> | KALDI=1] [HOLD=]
	$(CTC_QUANT) same-int8 $(RUN) --against $(or $(AGAINST),HEAD) $(if $(CALIB),--calibration $(CALIB)) $(CTC_HEARD)

SPEED_LOG_ctc = $(UNIT_APP)/build_ctc/unit.log
SPEED_ESPDL_ctc = ml/artifacts/command_ctc/probe/command_ctc/command_ctc.espdl

##@ Command: rnnt track (E11-T20)

.PHONY: rnnt-ptq
rnnt-ptq: ## Rung 2: three graphs with each calibration, Gate 3 after int8 beside float, rows rnnt_*: RUN=<run>
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.command.rnnt.quant ptq $(RUN)

##@ Command: Gate 3 (E11-T13, E11-T17)

.PHONY: command-eval
# SET is a command set file from the repo root; CONTRACT=<build> hears a run through the contract's pitch as the chip
# computes it, the build read only by the ladder; KALDI=1 through Kaldi's as the board ran it until 29/10; HOLD puts
# those pitch dims at the run's train mean.
command-eval: ## Score Gate 3 of a track on the board sessions: TRACK=kws|ctc|rnnt RUN=<run> [SET=] [CONTRACT=<build> | KALDI=1] [HOLD=voicing|f0|pitch]
	$(ML) --extra train --extra espdl --extra swiftf0 python -m srpipe.tasks.command.eval $(TRACK) $(RUN) $(if $(SET),--commands $(abspath $(SET))) \
	  $(if $(CONTRACT),--contract-pitch) $(if $(KALDI),--kaldi-pitch) $(if $(HOLD),--hold $(HOLD))

##@ Noise suppression: ns candidates (E9-T3, E9-T4)

.PHONY: ns-data ns-pilot ns-smoke ns-train ns-pause ns-resume ns-eval ns-bench ns-gtcrn-deploy ns-ulunas-deploy
ns-data: screen ## Split, pools and held val/test sets of the ns branch into data/splits/ns, interim and processed
	$(ML) python -m srpipe.tasks.ns.data clean && uv run python -m srpipe.tasks.ns.data split \
	  && uv run python -m srpipe.tasks.ns.data pool && uv run python -m srpipe.tasks.ns.data sets

ns-pilot: ## Write ns training examples and a DNSMOS report of the targets to cache/listen/ns/pilot, to hear first
	$(ML) python -m srpipe.tasks.ns.data pilot

ns-smoke: ## Train every ns candidate a few small steps on the CPU through the real loader, to time it
	$(ML_CPU) --extra train python -m srpipe.tasks.ns.train --smoke

# Ctrl-C or make ns-pause pauses after the step under way.
ns-train: ## Train RNNoise-16k and NSNet-16k S/M/L on identical batches on the GPU [RESUME=<run>]
	$(ML) --extra train python -m srpipe.tasks.ns.train $(if $(RESUME),--resume $(RESUME))

ns-pause: ## Pause the running ns training after the step under way; make ns-resume goes on
	@for f in ml/artifacts/ns/runs/*/train.pid; do \
	  pid=$$(cat $$f 2>/dev/null); \
	  if [ -n "$$pid" ] && grep -aq srpipe.tasks.ns.train /proc/$$pid/cmdline 2>/dev/null; then \
	    kill -INT $$pid && echo "$$(dirname $$f): pauses after the step under way"; exit 0; \
	  fi; \
	done; echo "no ns training is running"

ns-resume: ## Go on with the latest paused ns run from the state it saved
	$(ML) --extra train python -m srpipe.tasks.ns.train --resume

ns-eval: ## Score the last ns run against the OM-LSA floor on the held val and test sets into its eval/
	$(ML) --extra train python -m srpipe.tasks.ns.eval score --set val \
	  && uv run --extra train python -m srpipe.tasks.ns.eval score --set test

ns-bench: ## Score OM-LSA and an ns run's candidates on the afe bench's fan and music mixtures [RUN=<run>] [EPOCH=<e>]
	$(ML) --extra train python -m srpipe.tasks.ns.eval bench $(if $(RUN),--run $(RUN)) $(if $(EPOCH),--epoch $(EPOCH))

ns-gtcrn-deploy: ## GTCRN's pinned DNS3 weights, held to StreamGTCRN by the mirror, into firmware/models/ns and models.lock.json (E9-T16)
	$(ML_CPU) --extra train python -m srpipe.tasks.ns.gtcrn deploy

ns-ulunas-deploy: ## UL-UNAS's pinned DNS3 weights, held to StreamULUNAS by the mirror, into firmware/models/ns and models.lock.json (E9-T20)
	$(ML_CPU) --extra train python -m srpipe.tasks.ns.ulunas deploy

##@ Measurements

.PHONY: measure report
measure: ## Merge bench CSVs into docs/measurements/budget.md
	python3 -m tools.budget

report: measure ## Rebuild every number in docs/measurements/ with one command
	cd ml && ./scripts/60_eval_board.sh

##@ Firmware builds (KEHOACH 4.5.8)

.PHONY: fw-dev fw-bench fw-bench-flash fw-prod
fw-dev: ## Build the dev profile
	@$(call fresh_sdkconfig,firmware/sdkconfig,$(FW_DEFAULTS) firmware/sdkconfig.dev)
	cd firmware && $(IDF_DEV) build

fw-bench: ## Build the bench profile, the only one numbers are reported from [MICS=1: one microphone] [BOARD=C] [NS=gtcrn|ulunas] [VAD=silero|none]
	$(if $(NS),@mkdir -p firmware/$(BENCH_BUILD) && [ "$$(cat firmware/$(NS_LAYER) 2>/dev/null)" = "$(NS_LINE)" ] \
	  || echo "$(NS_LINE)" > firmware/$(NS_LAYER))
	$(if $(VAD),@mkdir -p firmware/$(BENCH_BUILD) && \
	  [ "$$(cat firmware/$(VAD_LAYER) 2>/dev/null)" = "$$(printf '%s\n' $(VAD_LINES))" ] \
	  || printf '%s\n' $(VAD_LINES) > firmware/$(VAD_LAYER))
	@$(call fresh_sdkconfig,firmware/$(BENCH_BUILD)/sdkconfig,$(FW_DEFAULTS) firmware/sdkconfig.bench \
	  $(addprefix firmware/,$(BENCH_LAYER) $(NS_LAYER) $(VAD_LAYER)))
	cd firmware && $(IDF_BENCH) build

# A test app leaves its own partition table on the board, so the product's goes back with the app, all in one esptool
# call: a reset between them boots the test app, which writes its model slot over models_0. OTA data stays.
fw-bench-flash: fw-bench recovery ## Flash the bench app to ota_0, the recovery app to factory, bootloader and table over the CH340; storage stays
	cd firmware/$(BENCH_BUILD) && python -m esptool --chip esp32s3 --port "$(PORT)" --baud $(FLASH_BAUD) write-flash \
	  --skip-flashed $$(sed -n 1p flash_args) $(PRODUCT_APPS)

fw-prod: ## Build the prod profile in build_prod, from its own sdkconfig
	rm -f firmware/build_prod/sdkconfig
	cd firmware && idf.py -B build_prod -D SDKCONFIG=build_prod/sdkconfig \
	  -D SDKCONFIG_DEFAULTS="$(SDKCONFIG_BASE);sdkconfig.prod$(SECRETS)" build

# The recovery app of the factory slot (KEHOACH 7.6, ADR-0050, ADR-0051). The signing key's path, when the builder
# holds one, rides in with sdkconfig.secrets.
RECOVERY_CHIP ?= esp32s3
RECOVERY_IDF ?= idf.py
RECOVERY_BUILD ?= build
RECOVERY_DEFAULTS := firmware/recovery/sdkconfig.defaults firmware/recovery/sdkconfig.defaults.$(RECOVERY_CHIP) \
  $(PARTITIONS_CSV) $(wildcard firmware/sdkconfig.secrets) $(wildcard firmware/components/*/Kconfig)
.PHONY: recovery signing-key
recovery: ## Build the recovery app of the factory slot into firmware/recovery/build (KEHOACH 7.6)
	@$(call fresh_sdkconfig,firmware/recovery/$(RECOVERY_BUILD)/sdkconfig,$(RECOVERY_DEFAULTS))
	cd firmware/recovery && $(RECOVERY_IDF) -B $(RECOVERY_BUILD) -D IDF_TARGET=$(RECOVERY_CHIP) -D SDKCONFIG=$(RECOVERY_BUILD)/sdkconfig \
	  -D SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.defaults.$(RECOVERY_CHIP)$(if $(SECRETS),;../sdkconfig.secrets)" build

signing-key: ## Make the RSA-3072 key that signs app images, outside the repo, never over an older one: KEY=<path>
	@case "$(abspath $(KEY))" in "" | $(CURDIR)/*) echo "usage: make signing-key KEY=<path outside the repo>"; exit 1;; esac
	@test ! -e "$(KEY)" || { echo "$(KEY) exists: a new key would leave every board signed with it unable to update"; exit 1; }
	espsecure generate-signing-key --version 2 --scheme rsa3072 "$(KEY)"
	@echo "point CONFIG_SECURE_BOOT_SIGNING_KEY of firmware/sdkconfig.secrets at $(KEY)"

##@ Board B: bridge, flash, monitor

BRIDGE_SESSION := board-bridge
bridge_up = netstat.exe -an -p TCP | tr -d '\r' | grep -q " $(BRIDGE_HOST):$(BRIDGE_TCP_PORT) .*LISTENING"

.PHONY: board-attach board-detach board-c-check flash monitor wifi wifi-point models-flash capture-flash capture-radio-off-flash
# The bridge runs on Windows' Python from its temp folder, with host/'s pyserial copied beside it.
# With no BOARD it serves the board whose serial chip usbipd lists as plugged in, and asks when both are.
board-attach: ## Serve the plugged-in board's COM port to WSL over RFC 2217, so every target reaches it at PORT [BOARD=B|C when both are plugged in] (KEHOACH 2.1)
	@command -v py.exe >/dev/null || { echo "board-attach needs Python on Windows (py.exe)"; exit 1; }
	@board='$(BOARD)'; id='$(BOARD_USB_ID)'; \
	if [ -z "$$board" ] && [ '$(origin BOARD_USB_ID)' = file ]; then \
	  plugged=$$(usbipd.exe list 2>/dev/null | tr -d '\r' | sed '/^Persisted/q'); \
	  if echo "$$plugged" | grep -q " $(BOARD_B_USB_ID) "; then board=B; fi; \
	  if echo "$$plugged" | grep -q " $(BOARD_C_USB_ID) "; then \
	    if [ "$$board" = B ]; then echo "boards B and C are both plugged in: name one with BOARD=B or BOARD=C"; exit 1; fi; \
	    board=C; id=$(BOARD_C_USB_ID); fi; \
	fi; board=$${board:-B}; \
	if usbipd.exe list 2>/dev/null | tr -d '\r' | grep " $$id " | grep -q Attached; then \
	  usbipd.exe detach --hardware-id $$id; fi; \
	if tmux has-session -t $(BRIDGE_SESSION) 2>/dev/null && $(bridge_up); then \
	  serving=$$(tmux show-environment -t $(BRIDGE_SESSION) BRIDGE_BOARD 2>/dev/null | cut -d= -f2); \
	  if [ "$${serving:-$$board}" = "$$board" ]; then echo "board $$board is on $(PORT) already"; exit 0; fi; \
	  echo "the bridge serves board $$serving: make board-detach, then make board-attach again"; exit 1; fi; \
	tmux kill-session -t $(BRIDGE_SESSION) 2>/dev/null; set -e; \
	win=$$(py.exe -3 -c "import sys, tempfile; print(sys.executable); print(tempfile.gettempdir())" | tr -d '\r'); \
	python=$$(wslpath -u "$$(echo "$$win" | sed -n 1p)"); dir=$$(wslpath -u "$$(echo "$$win" | sed -n 2p)")/esp_sr_bridge; \
	serial=$$(cd host && uv run python -c "import pathlib, serial; print(pathlib.Path(serial.__file__).parent)"); \
	mkdir -p "$$dir"; cp -rT "$$serial" "$$dir/serial"; cp host/src/srhost/bridge.py "$$dir/"; \
	tmux new-session -d -s $(BRIDGE_SESSION) -e BRIDGE_BOARD=$$board "cd '$$dir' && '$$python' bridge.py --usb-id $$id \
	  --host $(BRIDGE_HOST) --port $(BRIDGE_TCP_PORT) 2>&1 | tee bridge.log"; \
	for i in $$(seq 40); do \
	  if $(bridge_up); then echo "board $$board on $(PORT), bridge in tmux $(BRIDGE_SESSION)"; exit 0; fi; \
	  tmux has-session -t $(BRIDGE_SESSION) 2>/dev/null || break; sleep 0.5; done; \
	cat "$$dir/bridge.log"; echo "board $$board's bridge did not start"; exit 1

board-detach: ## Stop the board's bridge, which hands its COM port back to Windows programs
	@serving=$$(tmux show-environment -t $(BRIDGE_SESSION) BRIDGE_BOARD 2>/dev/null | cut -d= -f2); \
	if tmux kill-session -t $(BRIDGE_SESSION) 2>/dev/null; then echo "the bridge$${serving:+ of board $$serving} stopped"; \
	else echo "no bridge was running"; fi

# Never idf.py flash on the product: its flash_args put the app at factory, 1 MiB, and the rest over vision_0.
flash: recovery ## Flash and monitor the dev profile over the CH340: the app to ota_0, the recovery app to factory
	@$(call fresh_sdkconfig,firmware/sdkconfig,$(FW_DEFAULTS) firmware/sdkconfig.dev)
	cd firmware && $(IDF_DEV) build
	cd firmware/build && python -m esptool --chip esp32s3 --port "$(PORT)" --baud $(FLASH_BAUD) write-flash \
	  --skip-flashed $$(sed -n 1p flash_args) $(PRODUCT_APPS)
	cd firmware && idf.py -p $(PORT) monitor

monitor: ## Open the serial monitor on the CH340
	cd firmware && idf.py -p $(PORT) monitor

# Boards fetch updates from the address the api's BOARD_API_URL names, which moves with the PC's (KEHOACH 10.10); compose
# recreates a running api only when that line changed.
POINT_WEB = docker ps --filter name=sr-api --filter status=running -q | grep -q . \
  && (cd deploy && docker compose --profile web up -d --wait api >/dev/null 2>&1) || true

wifi: ## Put board B on a Wi-Fi network, the PC's by default, and point its broker, stream and update address at this PC (KEHOACH 7.2)
	cd host && uv run python -m srhost.wifi --port "$(PORT)" --web-env ../deploy/.env
	@$(POINT_WEB)

wifi-point: ## After the PC's address changed: keep the board's stored network, point its broker, stream and update address here, start the broker (KEHOACH 7.2)
	@docker ps --filter name=sr-emqx --filter status=running -q | grep -q . || $(MAKE) --no-print-directory broker-up
	cd host && uv run python -m srhost.wifi --port "$(PORT)" --point --web-env ../deploy/.env
	@$(POINT_WEB)

models-flash: ## Pack every model of contracts/models.lock.json and write models_0 of board B (KEHOACH 4.5.6, 6.1) [NS=gtcrn|ulunas] [VAD=silero|none]
	cd ml && PORT=$(PORT) BAUD=$(FLASH_BAUD) AFTER=$(AFTER) NS=$(CARRIED_NS) VAD=$(CARRIED_VAD) ./scripts/50_pack_and_flash.sh

PRODUCT_PARTS = python $$IDF_PATH/components/partition_table/parttool.py --port $(PORT) --baud $(FLASH_BAUD) \
  --partition-table-file $(PARTITIONS_CSV)
# Writes FILE $(2) at partition $(1) where board B's flash differs, without erasing the partition first (KEHOACH 2.1).
write_at = python -m esptool --chip esp32s3 --port "$(PORT)" --baud $(FLASH_BAUD) --after $(or $(AFTER),hard-reset) \
  write-flash --skip-flashed \
  $$($(PRODUCT_PARTS) get_partition_info --partition-name $(1) --info offset) $(2)

.PHONY: nvs-save nvs-restore storage-flash product recovery-flash
# NVS holds the roster, its voiceprints and the owner's thresholds; a test app that writes NVS runs between these
# two. The copy holds voiceprints, a person's data (KEHOACH 1.4), so it never lands in the repo.
nvs-save: ## Copy board B's NVS partition to FILE, a path outside the repo
	@case "$(abspath $(FILE))" in "" | $(CURDIR)/*) echo "usage: make nvs-save FILE=<path outside the repo>"; exit 1;; esac
	$(PRODUCT_PARTS) read_partition --partition-name nvs --output "$(abspath $(FILE))"

nvs-restore: ## Write FILE, a copy nvs-save made, back to board B's NVS partition
	@test -f "$(FILE)" || { echo "usage: make nvs-restore FILE=<a copy nvs-save made>"; exit 1; }
	$(PRODUCT_PARTS) write_partition --partition-name nvs --input "$(abspath $(FILE))"

storage-flash: fw-bench ## Write the bench build's LittleFS image, set.json among it, to board B's storage partition
	$(call write_at,storage,firmware/$(BENCH_BUILD)/storage.bin)

# Models and storage go first, each write leaving the chip in its loader: the product's first boot finds its models and
# keeps the NVS thresholds, and no test app left in ota_0 boots in between to write its own slots over models_0.
# Board C's serial lines reach no reset pin, so esptool waits for the owner to put the chip in its ROM loader. A stub left
# running keeps the flash baud, so one esptool call writes everything (KEHOACH 2.1).
LOADER_ATTEMPTS := 120
# The running app's log ends one esptool's wait as serial noise, so the wait for the button is a loop of them.
LOADER_TRIES := 300
BOARD_C_LOADER := hold the button, power-cycle the board, wait 2 s, release (KEHOACH 2.1)
# Write $(1) through board C's loader, waiting for the button. The watchdog reset restarts the app, whose log esptool
# then reads as a bad packet and fails although the write is verified: a try is done once it reached the reset.
define board_c_write
log=$$(mktemp) && for try in $$(seq $(LOADER_TRIES)); do \
  python -m esptool --chip esp32s3 --port "$(PORT)" --baud $(FLASH_BAUD) \
  --before no-reset --after watchdog-reset --connect-attempts $(LOADER_ATTEMPTS) \
  write-flash --skip-flashed $(1) 2>&1 | tee $$log; \
  grep -q "Hard resetting" $$log && rm -f $$log && exit 0; done; rm -f $$log; exit 1
endef
product: ## Put the product back on board B after test apps: models, storage, then firmware, and show its boot [SPEAKER=b0|b3] [MICS=1] [BOARD=C] [NS=gtcrn|ulunas] [VAD=silero|none]
	$(if $(SPEAKER),$(MAKE) --no-print-directory speaker-use SPEAKER=$(SPEAKER))
ifeq ($(BOARD),C)
	$(MAKE) --no-print-directory fw-bench
	$(MAKE) --no-print-directory recovery
	$(ML) python -m srpipe.export.pack_models artifacts/models.bin --lock $(if $(CARRIED_NS),--ns $(CARRIED_NS)) \
	  $(if $(CARRIED_VAD),--vad $(CARRIED_VAD))
	$(DETECT).pack $(VISION_DIR)
	@echo "hold the button, power-cycle the board, wait 2 s, release (KEHOACH 2.1)"
	models=$$($(PRODUCT_PARTS) get_partition_info --partition-name models_0 --info offset); \
	vision=$$($(PRODUCT_PARTS) get_partition_info --partition-name vision_0 --info offset); \
	storage=$$($(PRODUCT_PARTS) get_partition_info --partition-name storage --info offset); \
	cd firmware/$(BENCH_BUILD) && $(call board_c_write,$$(sed -n 1p flash_args) \
	  $(PRODUCT_APPS) $$models ../../ml/artifacts/models.bin \
	  $$vision $(VISION_DIR)/vision.bin $$storage storage.bin)
else
	$(MAKE) --no-print-directory models-flash AFTER=no-reset
	$(MAKE) --no-print-directory storage-flash AFTER=no-reset
	$(MAKE) --no-print-directory fw-bench-flash
endif
	cd host && uv run python -m srhost.boot --port "$(PORT)"

recovery-flash: recovery ## Write only the recovery app to the factory slot over USB: OTA never replaces it (KEHOACH 7.6) [BOARD=C]
ifeq ($(BOARD),C)
	@echo "$(BOARD_C_LOADER)"
	$(call board_c_write,$(call slot_offset,factory) firmware/recovery/$(RECOVERY_BUILD)/sr_recovery.bin)
else
	python -m esptool --chip esp32s3 --port "$(PORT)" --baud $(FLASH_BAUD) write-flash --skip-flashed \
	  $(call slot_offset,factory) firmware/recovery/$(RECOVERY_BUILD)/sr_recovery.bin
endif

# With a factory slot idf.py names factory the boot app, so the product goes to ota_0 and the recovery app to factory.
slot_offset = $(shell awk -F, '$$1 ~ /^$(1) *$$/ {gsub(/ /, "", $$4); print $$4}' $(PARTITIONS_CSV))
PRODUCT_APPS = $$(sed 1d flash_args | grep -v -e ota_data -e storage -e esp_sr.bin) $(call slot_offset,ota_0) esp_sr.bin \
  $(call slot_offset,factory) $(CURDIR)/firmware/recovery/$(RECOVERY_BUILD)/sr_recovery.bin

board-c-check: ## Run every block of board C through test_apps/board_c; the product goes back with make product BOARD=C
	@$(call fresh_sdkconfig,$(BOARD_C_APP)/sdkconfig,$(call app_defaults,$(BOARD_C_APP)) firmware/sdkconfig.board_c)
	cd $(BOARD_C_APP) && idf.py build
	@echo "hold the button, power-cycle the board, wait 2 s, release (KEHOACH 2.1)"
	cd $(BOARD_C_APP)/build && \
	  $(call board_c_write,$$(sed -n 1p flash_args) $$(sed 1d flash_args | grep -v -e ota_data -e storage))
	cd host && uv run python -m srhost.board_check --port "$(PORT)"

capture-flash: ## Flash test_apps/capture, the raw-only recorder (E5-T12)
	cd $(CAPTURE_APP) && idf.py -p $(PORT) flash $(ONLY_CHANGED)

capture-radio-off-flash: ## Flash capture that records 60 s with the radio off, then sends: the Wi-Fi off floor (E2-T4)
	cd $(CAPTURE_APP) && idf.py -B build_radio_off -D SDKCONFIG=build_radio_off/sdkconfig \
	  -D CAPTURE_PROFILE=radio_off -p $(PORT) flash $(ONLY_CHANGED)

##@ Board B: calibration (E2-T5, E2-T6)

.PHONY: calib-flash calib-estimate calib-write calib-shift
calib-flash: ## Flash test_apps/calib, the console that stores NVS calib/*
	cd $(CALIB_APP) && idf.py -p $(PORT) flash $(ONLY_CHANGED)

calib-estimate: ## Estimate balance from frontal white noise sessions: SESSIONS="<dir> <dir> ..."
	cd host && uv run python -m srhost.calib estimate $(SESSIONS)

calib-write: ## Write a balance file to the board: CSV=docs/measurements/calib/<board>_balance.csv
	cd host && uv run python -m srhost.calib write ../$(CSV) --port $(PORT)

calib-shift: ## Store NVS calib/pcm_shift through test_apps/calib: SHIFT=13
	@test -n "$(SHIFT)" || { echo "usage: make calib-shift SHIFT=<8..16>"; exit 1; }
	cd host && uv run python -m srhost.calib shift $(SHIFT) --port $(PORT)

##@ Board B: test apps

# Where srpipe.scenes.compare prepare wrote the items, read from ml/ only when a recipe needs it.
COMPARE_ITEMS = $(shell $(ML) --quiet python -c "from srpipe.core.config import data_paths; print(data_paths()['interim'] / 'scenes' / 'afe_compare')")

.PHONY: bench-board bss espsr-compare ai-probe ai-unit ai-unit-gtcrn ai-unit-ulunas ai-unit-rnnt ai-unit-speaker ai-unit-ctc ai-unit-pitch ai-unit-wake ai-unit-cores \
  ai-profile listen-unit
bench-board: ## Run bench_afe on board B, keep its rows in docs/measurements/bench, then rebuild budget.md [BOARD=C]
	@$(call fresh_sdkconfig,$(BENCH_APP)/sdkconfig,$(call app_defaults,$(BENCH_APP)) firmware/sdkconfig.afe)
	cd $(BENCH_APP) && idf.py build
ifeq ($(BOARD),C)
	@echo "hold the button, power-cycle the board, wait 2 s, release (KEHOACH 2.1)"
	cd $(BENCH_APP)/build && \
	  $(call board_c_write,$$(sed -n 1p flash_args) $$(sed 1d flash_args | grep -v -e ota_data -e storage))
	cd $(BENCH_APP) && pytest pytest_bench_afe.py $(ON_RUNNING_BOARD) -s
else
	cd $(BENCH_APP) && pytest pytest_bench_afe.py $(ON_BOARD) -s
endif
	python3 -m tools.budget

# The board and this PC share a network (make wifi); Docker Desktop publishes the receiver's port on it.
# Docker Desktop still starting after WSL restarts leaves docker, and so the receiver, hanging without a word.
DOCKER_ANSWER_S := 20
bss: ## Separate live talkers on board B, one WAV per seat: asks mode, seats, ns, seconds, delay [MODE= SEATS= NS= SECONDS= DELAY=]
	@test -f host/.env || { echo "copy host/.env.example to host/.env and fill it"; exit 1; }
	@timeout $(DOCKER_ANSWER_S) docker info >/dev/null 2>&1 || \
	  { echo "Docker Desktop does not answer: start it, wait until it runs, then make bss again"; exit 1; }
	@$(call fresh_sdkconfig,$(BSS_LIVE_APP)/sdkconfig,$(call app_defaults,$(BSS_LIVE_APP)) firmware/sdkconfig.afe)
	cd $(BSS_LIVE_APP) && idf.py build
	cd $(BSS_LIVE_APP) && BSS_LIVE_DATA_ROOT="$(DATA_ROOT)" BSS_LIVE_STREAM_PORT="$(STREAM_PORT)" \
	  BSS_LIVE_MODE="$(MODE)" BSS_LIVE_SEATS="$(SEATS)" BSS_LIVE_NS="$(NS)" BSS_LIVE_SECONDS="$(SECONDS)" \
	  BSS_LIVE_DELAY="$(DELAY)" \
	  pytest pytest_bss_live.py $(ON_BOARD) -s

espsr-compare: ## Run every board variant of KEHOACH 3.16 on board B into interim/scenes/afe_compare [ONLY="<item> ..."]
	@$(call fresh_sdkconfig,$(ESPSR_APP)/sdkconfig,$(call app_defaults,$(ESPSR_APP)))
	cd $(ESPSR_APP) && idf.py build
	cd $(ESPSR_APP) && ESPSR_COMPARE_ITEMS=$(COMPARE_ITEMS) ESPSR_COMPARE_ONLY="$(ONLY)" pytest pytest_espsr_compare.py \
	  $(ON_BOARD) -s

# CTC_RUN=<run> CTC_ROW=<row of its int8/ladder.yaml> streams that graph; CTC_KALDI=1 CTC_HOLD=voicing takes the row
# of its int8_kaldi_voicing/.
ai-probe: ## Export the probes of E11-T10 (TCN), E11-T17 (kws), E11-T12 (ctc) and E9-T10 (ns) into ai_engine/test_apps/unit
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.wake.quant probe
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.command.kws.quant probe
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.command.ctc.probe $(if $(CTC_RUN),--run $(CTC_RUN) --row $(CTC_ROW)) $(if $(CTC_KALDI),--kaldi-pitch) $(if $(CTC_HOLD),--hold $(CTC_HOLD))
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.ns.quant probe

# Both model slots end erased; with CTC_RUN, Gate 3 is counted on the chip's decisions, round by round as the voice
# partition holds them.
ai-unit: ai-probe ## Run the ai_engine suite on board B at bench's compiler settings [CTC_RUN= CTC_ROW=]
	@$(call fresh_sdkconfig,$(UNIT_APP)/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && rm -f build/unit.status && idf.py build && \
	  $(WRITE_PART) models_0 --input main/probe/ctc_models.bin && \
	  $(WRITE_PART) models_1 --input main/probe/ns_models.bin && \
	  : > build/unit.log && skip=n && \
	  for gate in $$(ls main/probe/ctc_gate_*.bin 2>/dev/null | sort -V | sed 1d); do \
	    $(WRITE_PART) voice --input $$gate || exit 1; \
	    { pytest pytest_unit.py $(ON_BOARD) -s --skip-autoflash $$skip; echo $$? > build/unit.status; } 2>&1 \
	      | tee -a build/unit.log; \
	    [ $$(cat build/unit.status) -eq 0 ] || exit 1; skip=y; \
	  done && \
	  if [ -f main/probe/ctc_gate_0.bin ]; then \
	    $(WRITE_PART) voice --input main/probe/ctc_gate_0.bin; \
	  else \
	    $(ERASE_PART) voice; \
	  fi && \
	  { pytest pytest_unit.py $(ON_BOARD) -s --skip-autoflash $$skip; echo $$? > build/unit.status; } 2>&1 \
	    | tee -a build/unit.log; \
	  exit $$(cat build/unit.status 2>/dev/null || echo 1)
	@if [ -f $(UNIT_APP)/main/probe/ctc_gate.json ]; then \
	  cd ml && uv run --extra train python -m srpipe.tasks.command.ctc.probe --gate-log ../$(UNIT_APP)/build/unit.log; \
	fi

# rnnt/probe.py's three graphs go to model slot 0, every rnnt call is checked against Python and timed; slot 0 ends
# erased.
ai-unit-rnnt: ## Run the rnnt build of the ai_engine suite on board B [RNNT_RUN=<run> RNNT_ROW=<rnnt_* row>] (E11-T20)
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.command.rnnt.probe \
	  $(if $(RNNT_RUN),--run $(RNNT_RUN) --row $(RNNT_ROW))
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_rnnt/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && rm -f build_rnnt/unit.status && idf.py -B build_rnnt -D SDKCONFIG=build_rnnt/sdkconfig -D UNIT_PROFILE=rnnt build && \
	  $(WRITE_PART) models_0 --input main/probe/rnnt_models.bin && \
	  if [ -f main/probe/rnnt_gate.bin ]; then \
	    $(WRITE_PART) voice --input main/probe/rnnt_gate.bin; \
	  else \
	    $(ERASE_PART) voice; \
	  fi && \
	  { pytest pytest_unit.py $(ON_BOARD) --build-dir build_rnnt -s; echo $$? > build_rnnt/unit.status; } 2>&1 \
	    | tee build_rnnt/unit.log; \
	  exit $$(cat build_rnnt/unit.status 2>/dev/null || echo 1)
	@if [ -f $(UNIT_APP)/main/probe/rnnt_gate.json ]; then \
	  cd ml && uv run --extra train python -m srpipe.tasks.command.rnnt.probe --gate-log ../$(UNIT_APP)/build_rnnt/unit.log; \
	fi

# A row of the ctc ladder goes to model slot 0 with one of its layers; each streams a chunk a step, checked against
# Python bit for bit and timed module by module; slot 0 ends erased. Without RUN the net is the config's on random
# weights, so SET="recipe=zipformer" times a recipe ahead of its training. Board C has no reset line: one loader session
# writes the app and the models, and the product goes back with make product BOARD=C.
ai-unit-ctc: ## Run the ctc build of the ai_engine suite on board B: RUN=<run> ROW=<row of its ladder> [CONTRACT=<build> | KALDI=1] [HOLD=] | [SET="recipe=<name> ..."] [IN_FLASH=1] [BOARD=C] (E11-T30)
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.command.ctc.probe --net-only \
	  $(if $(RUN),--run $(RUN) --row $(ROW) $(CTC_HEARD),$(foreach s,$(SET),--set $(s))) $(if $(IN_FLASH),--in-flash)
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_ctc/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && rm -f build_ctc/unit.status && idf.py -B build_ctc -D SDKCONFIG=build_ctc/sdkconfig -D UNIT_PROFILE=ctc build
ifeq ($(BOARD),C)
	@echo "$(BOARD_C_LOADER)"
	cd $(UNIT_APP)/build_ctc && $(call board_c_write,$$(sed -n 1p flash_args) \
	  $$(sed 1d flash_args | grep -v -e ota_data -e storage) $(call unit_offset,models_0) ../main/probe/ctc_models.bin)
	cd $(UNIT_APP) && pytest pytest_unit.py $(ON_RUNNING_BOARD) -s 2>&1 | tee build_ctc/unit.log
else
	cd $(UNIT_APP) && $(WRITE_PART) models_0 --input main/probe/ctc_models.bin && \
	  { pytest pytest_unit.py $(ON_BOARD) --build-dir build_ctc -s; echo $$? > build_ctc/unit.status; } 2>&1 \
	    | tee build_ctc/unit.log; \
	  exit $$(cat build_ctc/unit.status 2>/dev/null || echo 1)
endif

# A row of speaker-ptq's ladder goes to model slot 0, its window is checked against Python and timed; slot 0 ends
# erased. CHAIN=1 puts the deployed speaker there instead and the chain's windows in voice, run from PCM to decision.
# CORES=2 builds AI_ENGINE_CORES_TWO in a build folder of its own, so switching never reuses the other's sdkconfig.
SPEAKER_BUILD = build_speaker$(if $(filter 2,$(CORES)),_two)
ai-unit-speaker: ## Run the speaker build of the ai_engine suite on board B: RUN=<run> ROW=<row of its int8/ladder.yaml> [CUT_RANGE="<first op> <last op>"] [CUTS=<n>] [IN_FLASH=1] [CHAIN=1 [WORKERS=6] | PCM=<int16 .npy>] [CORES=2] [LOAN_CAP=<bytes>] (E11-T25, E11-T26, E11-T31, E11-T35)
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.speaker.probe --run $(RUN) --row $(ROW) $(if $(CUT_RANGE),--cut-range $(CUT_RANGE)) $(if $(CUTS),--cuts $(CUTS)) $(if $(IN_FLASH),--in-flash) \
	  $(if $(CHAIN),--chain) $(if $(PCM),--pcm $(abspath $(PCM))) $(if $(WORKERS),--workers $(WORKERS))
	@$(call fresh_sdkconfig,$(UNIT_APP)/$(SPEAKER_BUILD)/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && rm -f $(SPEAKER_BUILD)/unit.status && idf.py -B $(SPEAKER_BUILD) -D SDKCONFIG=$(SPEAKER_BUILD)/sdkconfig -D UNIT_PROFILE=speaker -D UNIT_CORES=$(or $(CORES),1) \
	  -D UNIT_LOAN_CAP=$(or $(LOAN_CAP),0) build && \
	  $(WRITE_PART) models_0 --input main/probe/speaker_models.bin && \
	  $(if $(CHAIN),$(WRITE_PART) voice --input main/probe/speaker_chain.bin,$(ERASE_PART) voice) && \
	  { pytest pytest_unit.py $(ON_BOARD) --build-dir $(SPEAKER_BUILD) -s; echo $$? > $(SPEAKER_BUILD)/unit.status; } 2>&1 \
	    | tee $(SPEAKER_BUILD)/unit.log; \
	  exit $$(cat $(SPEAKER_BUILD)/unit.status 2>/dev/null || echo 1)

# A row of pitch-ptq's ladder goes to model slot 0 with its cuts; one window is checked against Python and timed,
# module by module too; slot 0 ends erased (KEHOACH 3.11 step 2). With STEP the graph streams STEP frames a call
# instead and the window goes through it call by call (step 3.2); with CHAIN PCM goes through the front end, the
# network and the decode as the product runs them (step 3.4).
ai-unit-pitch: ## Run the pitch build of the ai_engine suite on board B: RUN=<run> ROW=<row of its int8/ladder.yaml> [FRAMES=<n>] [CUT_RANGE="<first op> <last op>"] [CUTS=<n>] [STEP=<frames a call>] [CHAIN=1] (E11-T37)
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.pitch.probe --run $(RUN) --row $(ROW) \
	  $(if $(FRAMES),--frames $(FRAMES)) $(if $(CUT_RANGE),--cut-range $(CUT_RANGE)) $(if $(CUTS),--cuts $(CUTS)) \
	  $(if $(STEP),--stream $(STEP)) $(if $(CHAIN),--chain)
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_pitch/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && rm -f build_pitch/unit.status && idf.py -B build_pitch -D SDKCONFIG=build_pitch/sdkconfig -D UNIT_PROFILE=pitch build && \
	  $(WRITE_PART) models_0 --input main/probe/pitch_models.bin && \
	  { pytest pytest_unit.py $(ON_BOARD) --build-dir build_pitch -s; echo $$? > build_pitch/unit.status; } 2>&1 \
	    | tee build_pitch/unit.log; \
	  exit $$(cat build_pitch/unit.status 2>/dev/null || echo 1)

unit_offset = $(shell awk -F, '$$1 ~ /^$(1) *$$/ {gsub(/ /, "", $$4); print $$4}' $(UNIT_PARTITIONS))
# Board C has no reset line: the app and the model image go in one loader session, then pytest only reads its port.
ai-unit-vad: ## Hold a row of the vad ladder to ESP-PPQ on board B: model->test() of the graph and its cuts, then chunks streamed with the state fed back, timed: RUN=<run> ROW=<input>/<row>|timing [CUTS=<n>] [CHUNKS=<n>] [IN_FLASH=1] [BOARD=C]
	$(ML_CPU) --extra train --extra espdl --extra silero python -m srpipe.tasks.vad.probe --run $(RUN) --row $(ROW) \
	  $(if $(CUTS),--cuts $(CUTS)) $(if $(CHUNKS),--chunks $(CHUNKS)) $(if $(IN_FLASH),--in-flash)
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_vad/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && idf.py -B build_vad -D SDKCONFIG=build_vad/sdkconfig -D UNIT_PROFILE=vad build
ifeq ($(BOARD),C)
	@echo "$(BOARD_C_LOADER)"
	cd $(UNIT_APP)/build_vad && $(call board_c_write,$$(sed -n 1p flash_args) \
	  $$(sed 1d flash_args | grep -v -e ota_data -e storage) $(call unit_offset,models_1) ../main/probe/vad_models.bin)
	cd $(UNIT_APP) && pytest pytest_unit.py $(ON_RUNNING_BOARD) -s 2>&1 | tee build_vad/unit.log
else
	cd $(UNIT_APP) && $(WRITE_PART) models_1 --input main/probe/vad_models.bin && \
	  pytest pytest_unit.py $(ON_BOARD) --build-dir build_vad -s 2>&1 | tee build_vad/unit.log
endif

# The pictures and expectations come from the lock's detect row, ESP-PPQ simulating it on the CPU; the good image goes
# to models_0, the one with a flipped .espdl byte to voice, the pictures to models_1 (KEHOACH 3.18 step 5). TAPS adds
# those blocks' outputs to the image and the check, to find the first one the chip computes otherwise; PATCHES exports
# the image under more export patches, which keep every integer, to time them without a new run (KEHOACH 3.14 step 2.3).
# RUN probes a run not deployed, to time another S without touching the lock (E15-T11). DROP exports the image without
# those of the run's export patches. KEEP=1 rebuilds and runs only the firmware, on the images the last probe left on
# the board, to time a change of ai_engine's ops.
ai-unit-detect: ## Hold the detect branch to ESP-PPQ on eight COCO pictures on board B, and refuse a bad sha256 (E15-T5) [TAPS="<block> ..."] [PATCHES="<patch> ..."] [DROP="<patch> ..."] [RUN=<run>] [KEEP=1]
	$(if $(KEEP),,$(ML_CPU) --extra train --extra espdl --extra detect python -m srpipe.tasks.detect.probe \
	  $(if $(TAPS),--taps $(TAPS)) $(if $(PATCHES),--patches $(PATCHES)) $(if $(DROP),--drop $(DROP)) \
	  $(if $(RUN),--run $(abspath $(RUN))))
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_detect/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && rm -f build_detect/unit.status && idf.py -B build_detect -D SDKCONFIG=build_detect/sdkconfig -D UNIT_PROFILE=detect build && \
	  $(if $(KEEP),,$(WRITE_PART) models_0 --input main/probe/detect_vision.bin && \
	  $(WRITE_PART) voice --input main/probe/detect_broken.bin && \
	  $(WRITE_PART) models_1 --input main/probe/detect_pictures.bin &&) \
	  { pytest pytest_unit.py $(ON_BOARD) --build-dir build_detect -s; echo $$? > build_detect/unit.status; } 2>&1 \
	    | tee build_detect/unit.log; \
	  exit $$(cat build_detect/unit.status 2>/dev/null || echo 1)

ai-unit-cores: ## Run the product's four graphs on core 0, preempting each other as xac_task and nhan_task do, beside sach's frames on core 1, on board B: each one's bits alone (E11-T37)
	$(ML) python -m srpipe.export.pack_models artifacts/models.bin --lock
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_cores/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && rm -f build_cores/unit.status && idf.py -B build_cores -D SDKCONFIG=build_cores/sdkconfig -D UNIT_PROFILE=cores build && \
	  $(WRITE_PART) models_0 --input $(CURDIR)/ml/artifacts/models.bin && \
	  { pytest pytest_unit.py $(ON_BOARD) --build-dir build_cores -s; echo $$? > build_cores/unit.status; } 2>&1 \
	    | tee build_cores/unit.log; \
	  exit $$(cat build_cores/unit.status 2>/dev/null || echo 1)

# A hand-written ns net's C on the board, profile $(1) of the unit app: its golden bit for bit, then a hop's time.
define ns_net_unit
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_$(1)/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && idf.py -B build_$(1) -D SDKCONFIG=build_$(1)/sdkconfig -D UNIT_PROFILE=$(1) build
	$(if $(filter C,$(BOARD)),@echo "$(BOARD_C_LOADER)")
	$(if $(filter C,$(BOARD)),cd $(UNIT_APP)/build_$(1) && \
	  $(call board_c_write,$$(sed -n 1p flash_args) $$(sed 1d flash_args | grep -v -e ota_data -e storage)))
	cd $(UNIT_APP) && pytest pytest_unit.py $(if $(filter C,$(BOARD)),$(ON_RUNNING_BOARD),$(ON_BOARD) --build-dir build_$(1)) -s
endef

ai-unit-gtcrn: ## GTCRN's C on board B: its golden bit for bit, then a hop's time with the state in internal RAM and PSRAM (ADR-0047) [BOARD=C]
	$(call ns_net_unit,gtcrn)

ai-unit-ulunas: ## UL-UNAS's C on board B: its golden bit for bit, then a hop's time with the state in internal RAM and PSRAM (ADR-0048) [BOARD=C]
	$(call ns_net_unit,ulunas)

KERNELS_HOST_BUILD := firmware/components/ai_engine/test_apps/host/build_kernels
ai-kernels: ## Run the plain C kernels against the PIE ones on board B, and their PC build against the board (ADR-0045) [BOARD=C]
	cmake -S firmware/components/ai_engine/test_apps/host -B $(KERNELS_HOST_BUILD) -DCMAKE_BUILD_TYPE=Release >/dev/null && \
	  cmake --build $(KERNELS_HOST_BUILD) --target ai_engine_kernels_host -j
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_kernels/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && idf.py -B build_kernels -D SDKCONFIG=build_kernels/sdkconfig -D UNIT_PROFILE=kernels build
ifeq ($(BOARD),C)
	@echo "hold the button, power-cycle the board, wait 2 s, release (KEHOACH 2.1)"
	cd $(UNIT_APP)/build_kernels && \
	  $(call board_c_write,$$(sed -n 1p flash_args) $$(sed 1d flash_args | grep -v -e ota_data -e storage))
	cd $(UNIT_APP) && KERNELS_HOST=$(CURDIR)/$(KERNELS_HOST_BUILD)/ai_engine_kernels_host \
	  pytest pytest_kernels.py $(ON_RUNNING_BOARD) -s
else
	cd $(UNIT_APP) && KERNELS_HOST=$(CURDIR)/$(KERNELS_HOST_BUILD)/ai_engine_kernels_host \
	  pytest pytest_kernels.py $(ON_BOARD) --build-dir build_kernels -s
endif

ai-unit-wake: ## Stream the wake TCN of wake.yaml, random weights, on board B: its profile in build_wake/unit.log [STEP=<hops a call>] (E11-T11)
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.wake.quant probe $(if $(STEP),--step $(STEP))
	@$(call fresh_sdkconfig,$(UNIT_APP)/build_wake/sdkconfig,$(call app_defaults,$(UNIT_APP)))
	cd $(UNIT_APP) && rm -f build_wake/unit.status && idf.py -B build_wake -D SDKCONFIG=build_wake/sdkconfig -D UNIT_PROFILE=wake build && \
	  { pytest pytest_unit.py $(ON_BOARD) --build-dir build_wake -s; echo $$? > build_wake/unit.status; } 2>&1 \
	    | tee build_wake/unit.log; \
	  exit $$(cat build_wake/unit.status 2>/dev/null || echo 1)

# Step 2.2 of KEHOACH 3.14's procedure, any branch: LOG holds esp-dl's profile_module table of a board run, ESPDL
# the model that ran, its .info beside it (make ai-unit-speaker leaves $(SPEAKER_BUILD)/unit.log and <run>/int8/<row>/).
ai-profile: ## Rank a board run's modules by time, each slow esp-dl path tagged with its patch: LOG=<log> ESPDL=<model> [TOP=40] (E11-T29)
	$(ML) --extra espdl python -m srpipe.compress.quant.espdl_profile --log $(abspath $(LOG)) --espdl $(abspath $(ESPDL)) \
	  $(if $(TOP),--top $(TOP))

# The locked models but the wake go to model slot 0, so every utterance has its window (KEHOACH 5.4); each window
# is decided as Python decides its int8 simulation, field by field.
listen-unit: ## Run svc_listen on board B over every Gate 3 session, round by round [SPEAKER=1: the speaker check on] (E11-T14, E11-T26)
	$(ML_CPU) --extra train --extra espdl python -m srpipe.tasks.command.ctc.probe --listen $(if $(SPEAKER),--speaker)
	$(ML) python -m srpipe.export.pack_models artifacts/models.bin --lock --skip wake
	@$(call fresh_sdkconfig,$(LISTEN_APP)/sdkconfig,$(call app_defaults,$(LISTEN_APP)))
	cd $(LISTEN_APP) && idf.py build
	$(WRITE_PART) models_0 --input ml/artifacts/models.bin
	@skip=n; for round in $$(ls $(LISTEN_APP)/main/probe/listen_*_voice.bin | sed 's/.*listen_\([0-9]*\)_voice.bin/\1/' | sort -n); do \
	  for part in models_1 voice; do \
	    $(WRITE_PART) $$part --input $(LISTEN_APP)/main/probe/listen_$${round}_$$part.bin || exit 1; \
	  done; \
	  { cd $(LISTEN_APP) && pytest pytest_unit.py $(ON_BOARD) -s --skip-autoflash $$skip; \
	    echo $$? > build/listen.status; cd $(CURDIR); } 2>&1 | tee $(LISTEN_APP)/build/listen_$$round.log; \
	  [ $$(cat $(LISTEN_APP)/build/listen.status) -eq 0 ] || exit 1; skip=y; \
	done

##@ Broker and host

.PHONY: broker-up broker-down host-live photo journal commands settings ota speakers speaker-enrol speaker-name speaker-forget
broker-up: ## Start the bench MQTT broker (needs deploy/.env and deploy/emqx/users.csv)
	@test -f deploy/.env || { echo "copy deploy/.env.example to deploy/.env and fill it"; exit 1; }
	@test -f deploy/emqx/users.csv || { echo "copy deploy/emqx/users.csv.example to deploy/emqx/users.csv and fill it; on a development machine add the srhost row host/.env names"; exit 1; }
# Made here, or Docker makes the mounted certificate folders as root and gen_certs.sh cannot write them.
	mkdir -p deploy/certs/broker deploy/certs/web
	cd deploy && docker compose up -d --wait

broker-down: ## Stop the bench MQTT broker
	cd deploy && docker compose down

.PHONY: web-up web-down web-build web-backup web-restore-drill backend-test web-seed
# The CTranslate2 checker of tts.yaml asr_fast, converted under the data root's cache/ct2/ the first time, and its name.
ASR_SPEC = cd ml && uv run python -c "from srpipe.core.config import data_paths, load_yaml; from srpipe.tts import CONFIG; \
  from srpipe.tts.engines import service_model, service_punct; tts = load_yaml(CONFIG); s = tts['asr_service']; \
  paths = data_paths(); print(service_model(tts, paths['cache']), s['archive'], s['runtime'], s['threads'], \
  s['decoding'], s['max_active_paths'], s['chunk_s'], service_punct(tts, paths['artifacts']), ','.join(s['fillers']))"

# The forced aligner of tts.yaml align, the one make spans uses: image, acoustic model, dictionary, their version, and
# the cache folder make spans downloaded the models into. The service names itself mfa-<image tag>+<acoustic>@<version>,
# short enough to sit beside the asr model in a transcript's 128-character model field.
ALIGN_SPEC = cd ml && uv run python -c "from srpipe.core.config import data_paths, load_yaml; from srpipe.tts import CONFIG; \
  a = load_yaml(CONFIG)['align']; print(a['image'], a['acoustic'], a['dictionary'], a['version'], \
  data_paths()['cache'] / 'mfa' / a['version'])"

# The extractor of tts.yaml speaker_service that make speaker-onnx wrote, the model name of its embeddings, its threads.
SPEAKER_SPEC = cd ml && uv run --extra train python -c "from srpipe.core.config import data_paths, load_yaml; \
  from srpipe.tts import CONFIG; from srpipe.scenes.speaker import service_speaker; \
  print(*service_speaker(load_yaml(CONFIG), data_paths()['cache']))"

.PHONY: speech-up
speech-up: ## Build and start the asr, align and speaker services beside the web, on the CPU: words timed, notes' speakers (KEHOACH 10.8, 10.18)
	@test -f deploy/.env || { echo "copy deploy/.env.example to deploy/.env and fill it"; exit 1; }
	@asr=$$($(ASR_SPEC)) || exit 1; speaker=$$($(SPEAKER_SPEC)) || exit 1; set -- $$asr $$($(ALIGN_SPEC)) $$speaker; \
	  test -f "$${14}/pretrained_models/acoustic/$${11}.zip" || { echo "no aligner models at $${14}: run make spans once"; exit 1; }; \
	  cd deploy && ASR_MODEL_SRC="$$1" ASR_MODEL_NAME="$$2" ASR_RUNTIME="$$3" ASR_THREADS="$$4" ASR_DECODING="$$5" \
	  ASR_MAX_ACTIVE_PATHS="$$6" ASR_CHUNK_S="$$7" ASR_PUNCT_SRC="$$8" ASR_FILLERS="$$9" \
	  SPEAKER_MODEL_SRC="$${15}" SPEAKER_MODEL_NAME="$${16}" SPEAKER_THREADS="$${17}" \
	  ALIGN_IMAGE="$${10}" ALIGN_ACOUSTIC="$${11}" ALIGN_DICTIONARY="$${12}" ALIGN_MODELS_SRC="$${14}" \
	  ALIGN_MODEL_NAME="mfa-$${10##*:}+$${11}@$${13}" docker compose --profile cpu up -d --build --wait asr align speaker

web-up: ## Start the web system with the broker: profile web, images built from this tree (KEHOACH 10.13)
	@test -f deploy/.env || { echo "copy deploy/.env.example to deploy/.env and fill it"; exit 1; }
	mkdir -p deploy/certs/broker deploy/certs/web
	cd deploy && docker compose --profile web up -d --build --wait
# The repo's script on stdin: a single-file mount keeps the inode the container started with.
	cd deploy && docker compose --profile web exec -T postgres sh -s < postgres/roles.sh
	cd deploy && docker compose --profile web --profile init run --rm minio-init

web-down: ## Stop the web system and the broker
	cd deploy && docker compose --profile web down

web-build: ## Build the web system's images from this tree without starting them
	cd deploy && docker compose --profile web build

web-backup: ## Dump Postgres and mirror MinIO into BACKUP_DIR of deploy/.env, keeping BACKUP_KEEP_DAYS (KEHOACH 10.13)
	sh deploy/backup/backup.sh

web-restore-drill: ## Restore the newest backup into a scratch database and compare it with the live one
	sh deploy/backup/restore-drill.sh

# The e2e's own database beside the live one, and its own Redis db: the suites burn speaker codes and steal queue jobs.
E2E_DATABASE_URL = $$(printf '%s' "$$DATABASE_URL" | sed -E 's\#/([^/?]+)(\?|$$)\#/\1_e2e\2\#')
E2E_REDIS_URL = $$(printf '%s' "$$REDIS_URL" | sed -E 's\#(redis://[^/]+)(/[0-9]+)?$$\#\1/1\#')

backend-test: ## Run the api's e2e suites on their own database and Redis db beside the live api's (needs backend/.env, KEHOACH 4.10)
	@test -f backend/.env || { echo "copy backend/.env.example to backend/.env and fill it"; exit 1; }
	cd deploy && docker compose --profile web up -d --wait postgres redis
	set -a && . backend/.env && set +a && db=$$(printf '%s' "$(E2E_DATABASE_URL)" | sed -E 's#^.*/([^/?]+)(\?.*)?$$#\1#') && \
	  case "$$db" in *_e2e) ;; *) echo "e2e database $$db is not one of its own"; exit 1;; esac && \
	  cd deploy && docker compose --profile web exec -T postgres sh -c \
	  "psql -U \"\$$POSTGRES_USER\" -d postgres -tAc \"SELECT 1 FROM pg_database WHERE datname = '$$db'\" | grep -q 1 \
	  || createdb -U \"\$$POSTGRES_USER\" '$$db'"
	# The suites feed the bridge themselves; a live link would race the deployed api for svc-api's session.
	# The upload ceilings and rate limits are CI's: the e2e tries the ceilings without a file of gigabytes, and the suites
	# call faster than any person, the rate suite with its own low limits.
	cd backend && set -a && . ./.env && set +a && unset MQTT_URL && export PACKAGE_MAX_BYTES=4194304 IMPORT_MAX_BYTES=4194304 \
	  RATE_ACCOUNT_PER_MINUTE=1000000 RATE_HEAVY_PER_MINUTE=1000000 \
	  DATABASE_URL="$(E2E_DATABASE_URL)" REDIS_URL="$(E2E_REDIS_URL)" && npx prisma migrate deploy && npm run test:e2e

.PHONY: worker worker-up worker-down worker-test
worker: ## Run the job worker on this machine outside Docker, from worker/.env; Ctrl-C stops it after the job in hand, twice gives the job back (KEHOACH 4.12)
	@test -f worker/.env || { echo "copy worker/.env.example to worker/.env and fill it"; exit 1; }
	cd worker && set -a && . ./.env && set +a && uv run python -m srworker

# The image's label says what it is made of: the same files need no build, and Docker forgets layers this large too soon
# to see that by itself.
WORKER_BUILT_FROM = $$(cat worker/Dockerfile worker/uv.sh $(foreach p,ml host worker,$(p)/pyproject.toml $(p)/uv.lock) | sha256sum | cut -c1-16)

# The container's settings (KEHOACH 10.13). Beside the web it joins the web's network, where the loopback ports of
# worker/.env have other names; from a machine of its own it uses the addresses as they are.
WORKER_COMPOSE = set -a && . worker/.env && set +a && \
  export WORKER_REPO_ROOT="$(CURDIR)" WORKER_USER="$$(id -u):$$(id -g)" WORKER_TZ="$$(cat /etc/timezone 2>/dev/null)" \
    WORKER_BUILT_FROM="$(WORKER_BUILT_FROM)" \
    SRPIPE_DATA_ROOT="$$(sed -n 's/^SRPIPE_DATA_ROOT=//p' ml/.env 2>/dev/null)" && \
  case "$$WORKER_DATABASE_URL" in *@127.0.0.1:*|*@localhost:*) \
    export WORKER_NETWORK=esp-sr_default WORKER_BESIDE_WEB=true WORKER_MINIO_ENDPOINT=minio:9000 \
      WORKER_API_URL=http://api:3001/api \
      WORKER_DATABASE_URL="$$(printf '%s' "$$WORKER_DATABASE_URL" | sed -E 's\#@(127\.0\.0\.1|localhost):[0-9]+/\#@postgres:5432/\#')";; esac && \
  docker compose -f deploy/worker.yml

worker-up: ## Build the job worker's container and start it, from worker/.env and ml/.env: this machine takes the web's jobs, also after a restart [WAIT=1: let the job in hand end first] (KEHOACH 10.13)
	@test -f worker/.env || { echo "copy worker/.env.example to worker/.env and fill it"; exit 1; }
	@grep -q '^SRPIPE_DATA_ROOT=/' ml/.env 2>/dev/null || { echo "set SRPIPE_DATA_ROOT=/... in ml/.env: the folder that holds raw/, interim/ and processed/"; exit 1; }
	@! pgrep -f '^\S*python\S* -m srworker$$' -u "$$(id -u)" -a | grep -v /opt/venv | grep -q . || { echo "make worker runs on this machine outside Docker: stop it first, two workers would share one name"; exit 1; }
	@[ "$$(docker image inspect -f '{{index .Config.Labels "sr.built-from"}}' sr-worker:local 2>/dev/null)" = "$(WORKER_BUILT_FROM)" ] \
	  || { $(WORKER_COMPOSE) build; }
	@job=$$(docker exec sr-worker pgrep -a -x make 2>/dev/null | head -1 | cut -d' ' -f2-); \
	  if [ -n "$$job" ] && [ -z "$(WAIT)" ]; then \
	    echo "the worker runs '$$job': stop it on the web, or make worker-up WAIT=1 to let it end first"; exit 1; fi; \
	  if [ -n "$$job" ]; then echo "waiting for '$$job' to end"; docker kill -s INT sr-worker >/dev/null && docker wait sr-worker >/dev/null; fi
	@$(WORKER_COMPOSE) up -d
	@docker logs --since 10s sr-worker 2>&1 | tail -3

worker-down: ## Stop the job worker's container; a job in hand saves what it has and goes back to the queue (KEHOACH 10.13)
	@$(WORKER_COMPOSE) down

worker-test: ## Test the job worker: catalogue, make runner, and the job table on the web profile's Postgres
	cd deploy && docker compose --profile web up -d --wait postgres
	cd worker && set -a && . ../backend/.env && . ../deploy/.env && set +a && \
	  WORKER_TEST_DATABASE_URL="$$DATABASE_URL" \
	  WORKER_TEST_ROLE_URL="postgresql://sr_worker:$$POSTGRES_WORKER_PASSWORD@127.0.0.1:5433/$$POSTGRES_DB" \
	  uv run pytest -q

# The container reads worker/voice/.env by itself; compose needs the volume's name from it too (KEHOACH 4.13).
VOICE_COMPOSE = VOICE_HF_VOLUME="$$(sed -n 's/^VOICE_HF_VOLUME=//p' worker/voice/.env)" docker compose -f deploy/voice.yml

.PHONY: voice-up voice-down voice-test
voice-up: ## Build and start the container that speaks the boards' lines on this machine's GPU, from worker/voice/.env (KEHOACH 10.17)
	@test -f worker/voice/.env || { echo "copy worker/voice/.env.example to worker/voice/.env and fill it"; exit 1; }
	$(VOICE_COMPOSE) up -d --build
	@docker logs --since 10s sr-voice 2>&1 | tail -3

voice-down: ## Stop the voice container; a line in hand goes back after ten minutes (KEHOACH 10.17)
	$(VOICE_COMPOSE) down

voice-test: ## Test what the voice container tells from a waveform, on sound made for it, without a GPU
	cd ml && uv run python -m unittest discover -s ../worker/voice/tests

web-seed: ## Make the first ADMIN (SEED_ADMIN_* of backend/.env) and the default command set, each once (KEHOACH 10.5, 10.14)
	@test -f backend/.env || { echo "copy backend/.env.example to backend/.env and fill it"; exit 1; }
	cd deploy && docker compose --profile web up -d --wait postgres
	cd backend && set -a && . ./.env && set +a && npx prisma migrate deploy && npx prisma db seed

host-live: ## Show every board live, and keep board C's pictures and detect's result under the data root
	cd host && uv run python -m srhost.live

photo: ## Ask the one board online (or DEVICE=<deviceId>) for a "chụp ảnh" picture, no voice, and print where the boxes landed (KEHOACH 3.19)
	cd host && uv run python -m srhost.vision $(if $(DEVICE),--device "$(DEVICE)") --capture PHOTO --once

journal: ## Ask the one board online (or DEVICE=<deviceId>) for a "ghi nhật ký" entry with no voice: speak the note after the beeps (KEHOACH 3.19)
	cd host && uv run python -m srhost.vision $(if $(DEVICE),--device "$(DEVICE)") --capture JOURNAL --once

vision-live: ## Board C's preview on a local page, with a sharpness figure for setting the lens by hand: DEVICE=<deviceId>
	cd host && uv run python -m srhost.vision --device "$(DEVICE)" --live

nav-log: ## Board C's raw positioning log to its card for MIN minutes, 0 stops it, sent home file by file: DEVICE=<deviceId> MIN= (KEHOACH 3.20)
	cd host && uv run python -m srhost.nav --device "$(DEVICE)" --minutes "$(MIN)"

nav-scenes: ## Score dsp.nav on every labelled positioning scene and check KEHOACH 3.20's levels; fails on a miss
	cd ml && uv run python -m srpipe.scenes.walk

# mc of the minio-init service copies the bucket, so this machine never holds MinIO's keys (KEHOACH 3.20).
nav-pull: ## Copy the raw positioning logs a board sent home to <data root>/raw/nav/<deviceId>/: DEVICE=<deviceId>
	@[ -n "$(DEVICE)" ] || { echo "say DEVICE=<deviceId>"; exit 1; }
	@[ -n "$(DATA_ROOT)" ] || { echo "host/.env names no SRPIPE_DATA_ROOT"; exit 1; }
	mkdir -p "$(DATA_ROOT)/raw/nav/$(DEVICE)"
	cd deploy && docker compose --profile web --profile init run --rm --entrypoint sh -v "$(DATA_ROOT)/raw/nav/$(DEVICE)":/out minio-init -c \
	  'mc alias set sr "$${MINIO_ENDPOINT:-http://minio:9000}" "$$MINIO_ROOT_USER" "$$MINIO_ROOT_PASSWORD" >/dev/null && \
	   mc mirror --overwrite "sr/boardfiles/$(DEVICE)/NAV" /out'

commands: ## Send a command set to one board, retained, and show its answer: DEVICE=<deviceId> SET=<file.json> [CLEAR=1]
	cd host && uv run python -m srhost.commands --device "$(DEVICE)" $(if $(CLEAR),--clear,"$(abspath $(SET))")

settings: ## Send SET_CONFIG to one board and show its answer: DEVICE=<deviceId> KEY=<afe/ns_engine|listen/wake|listen/source> VALUE=<n> (KEHOACH 7.3)
	cd host && uv run python -m srhost.settings --device "$(DEVICE)" --key "$(KEY)" --value "$(VALUE)"

# The LAN cannot reach WSL in NAT mode, so the image is served from a port Docker Desktop publishes (KEHOACH 4.6).
OTA_PORT = $(shell sed -n 's/^SRHOST_OTA_PORT=//p' host/.env 2>/dev/null)
ota: ## Update one board over Wi-Fi through its recovery app: DEVICE=<deviceId> BIN=<image> [KIND=MODELS] (KEHOACH 7.6)
	@test -n "$(DEVICE)" && test -f "$(BIN)" || { echo "usage: make ota DEVICE=<deviceId> BIN=<image> [KIND=MODELS]"; exit 1; }
	@test -n "$(OTA_PORT)" || { echo "set SRHOST_OTA_HOST and SRHOST_OTA_PORT in host/.env"; exit 1; }
	@mkdir -p "$(DATA_ROOT)/cache/ota"
	@docker rm -f sr-ota >/dev/null 2>&1 || true
	docker run -d --rm --name sr-ota -p $(OTA_PORT):$(OTA_PORT) -v "$(DATA_ROOT)/cache/ota":/ota:ro \
	  python:3.12-slim python -m http.server $(OTA_PORT) --directory /ota >/dev/null
	cd host && uv run python -m srhost.ota --device "$(DEVICE)" --bin "$(abspath $(BIN))" \
	  --stage "$(DATA_ROOT)/cache/ota" $(if $(KIND),--kind $(KIND)); r=$$?; docker rm -f sr-ota >/dev/null; exit $$r

speakers: ## Send a speaker roster to one board, retained, and show what it keeps: DEVICE=<deviceId> SET=<roster.json> | LIST=1 | CLEAR=1 (E11-T31)
	cd host && uv run python -m srhost.speakers --device "$(DEVICE)" \
	  $(if $(LIST),--list,$(if $(CLEAR),--clear,"$(abspath $(SET))"))

speaker-enrol: ## Enrol one person of the board's roster, prompting the commands to say: DEVICE=<deviceId> ID=spk_NNN [SET=<command set>] (E11-T31)
	cd host && uv run python -m srhost.speakers --device "$(DEVICE)" --enrol "$(ID)" $(if $(SET),--set "$(abspath $(SET))")

ROSTER ?= host/speakers/home_vi.json

speaker-name: ## Rename one person of the roster file, or add them with CONSENT=, and send it: DEVICE=<deviceId> ID=spk_NNN NAME="<name>" [CONSENT=<code>] [ROSTER=<file>] (E11-T31)
	cd host && uv run python -m srhost.speakers --device "$(DEVICE)" "$(abspath $(ROSTER))" --rename "$(ID)" \
	  --name "$(NAME)" $(if $(CONSENT),--consent "$(CONSENT)")

speaker-forget: ## Have the board drop one person's voiceprint and keep them on the roster: DEVICE=<deviceId> ID=spk_NNN [ROSTER=<file>] (E11-T31)
	cd host && uv run python -m srhost.speakers --device "$(DEVICE)" "$(abspath $(ROSTER))" --forget "$(ID)"

##@ Releases (KEHOACH 10.10: machines send them to the web system with their own token, nobody uploads by hand)

# The boards the S3 product is built for, each with its own layer (KEHOACH 2.1, 4.5.8).
RELEASE_BOARDS := B C
# The boards with a camera, the only ones a vision image goes to (KEHOACH 2.1).
VISION_BOARDS := C
RELEASE_DIR := ml/artifacts/release
# chip.yaml's default chip names a release's chip; the S31 fork's says esp32s31.
RELEASE_CHIP := $(shell sed -n 's/^default: *//p' ml/configs/common/chip.yaml)
FW_VERSION = $(shell sed -n 's/^set(PROJECT_VER "\(.*\)")$$/\1/p' firmware/CMakeLists.txt)
# The api's address and this machine's token come from worker/.env, or from CI's secrets of the same names.
SEND_RELEASE = cd worker && set -a && { [ ! -f .env ] || . ./.env; } && set +a && uv run python -m srworker.release
# A release names the commit it was built from, so nothing that goes into the app image may differ from that commit.
FW_DIRTY = git status --porcelain -- firmware contracts ':!firmware/models' ':!contracts/models.lock.json'
release_board = [ -n "$(filter $(BOARD),$(RELEASE_BOARDS))" ] && [ -z "$(NS)$(MICS)$(VAD)" ] \
  || { echo "usage: make $(1) BOARD=<$(RELEASE_BOARDS)>, the board's own product build: no NS=, MICS= or VAD="; exit 1; }

.PHONY: models-pack models-release vision-release release release-token espdl-ops
espdl-ops: ## Make the esp-dl list ai_engine links by from the chip's lock, as every deploy does (ADR-0056) [NEW_FIRMWARE=1 once PROJECT_VER is past every release]
	$(ML) python -m srpipe.export.espdl_ops $(if $(NEW_FIRMWARE),--new-firmware)

models-pack: ## Pack contracts/models.lock.json into each board's models image under ml/artifacts/release, a RELEASE line each [BOARD=B|C]
ifeq ($(BOARD),)
	@for board in $(RELEASE_BOARDS); do $(MAKE) --no-print-directory models-pack BOARD=$$board || exit 1; done
else
	@$(call release_board,models-pack)
	$(ML) python -m srpipe.export.pack_models $(CURDIR)/$(RELEASE_DIR)/models_$(BOARD).bin --lock $(if $(CARRIED_NS),--ns $(CARRIED_NS)) \
	  $(if $(CARRIED_VAD),--vad $(CARRIED_VAD))
	@echo "RELEASE kind=MODELS chip=$(RELEASE_CHIP) board=$(BOARD) min_fw=$(FW_VERSION) file=$(RELEASE_DIR)/models_$(BOARD).bin"
endif

models-release: ## Pack the lock's models for BOARD and send them to the web system as a MODELS release with this machine's token [MIN_FW=] [NOTE=]
	@$(call release_board,models-release)
	$(ML) python -m srpipe.export.espdl_ops --floor $(or $(MIN_FW),$(FW_VERSION))
	$(MAKE) --no-print-directory models-pack BOARD=$(BOARD)
	$(SEND_RELEASE) send MODELS $(RELEASE_CHIP) $(BOARD) $(CURDIR)/$(RELEASE_DIR)/models_$(BOARD).bin \
	  --commit $$(git rev-parse HEAD) --min-fw $(or $(MIN_FW),$(FW_VERSION)) $(if $(NOTE),--note "$(NOTE)")

vision-pack: ## Pack the lock's detect row into each camera board's vision image under ml/artifacts/release, a RELEASE line each [BOARD=C]
ifeq ($(BOARD),)
	@for board in $(VISION_BOARDS); do $(MAKE) --no-print-directory vision-pack BOARD=$$board || exit 1; done
else
	@$(call release_board,vision-pack)
	@[ -n "$(filter $(BOARD),$(VISION_BOARDS))" ] || { echo "vision-pack: board $(BOARD) has no camera; the vision boards are $(VISION_BOARDS)"; exit 1; }
	$(DETECT).pack $(VISION_DIR)
	@mkdir -p $(RELEASE_DIR)
	cat $(VISION_DIR)/vision.header.bin $(VISION_DIR)/vision.espdl.bin > $(RELEASE_DIR)/vision_$(BOARD).bin
	@echo "RELEASE kind=VISION chip=$(RELEASE_CHIP) board=$(BOARD) min_fw=$(FW_VERSION) file=$(RELEASE_DIR)/vision_$(BOARD).bin"
endif

vision-release: ## Pack the lock's detect row into the vision image and send it to the web system as a VISION release [MIN_FW=] [NOTE=]
	@$(call release_board,vision-release)
	$(MAKE) --no-print-directory vision-pack BOARD=$(BOARD)
	$(SEND_RELEASE) send VISION $(RELEASE_CHIP) $(BOARD) $(CURDIR)/$(RELEASE_DIR)/vision_$(BOARD).bin \
	  --commit $$(git rev-parse HEAD) --min-fw $(or $(MIN_FW),$(FW_VERSION)) $(if $(NOTE),--note "$(NOTE)")

# The recovery app takes only images signed with its own key (KEHOACH 7.6), so the image is checked against that key first.
release: ## Build BOARD's product image, signed, and send it to the web system as a FIRMWARE release with this machine's token [NOTE=]
	@$(call release_board,release)
	@[ -z "$$($(FW_DIRTY))" ] || { $(FW_DIRTY); echo "commit these first: a release names the commit its image was built from"; exit 1; }
	@grep -qx 'CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES=y' firmware/sdkconfig.secrets 2>/dev/null \
	  || { echo "firmware/sdkconfig.secrets does not sign app images, and boards take only signed ones (KEHOACH 7.6)"; exit 1; }
	$(MAKE) --no-print-directory fw-bench BOARD=$(BOARD)
	@key=$$(sed -n 's/^CONFIG_SECURE_BOOT_SIGNING_KEY="\(.*\)"$$/\1/p' firmware/sdkconfig.secrets); \
	  case "$$key" in /*) ;; *) key=firmware/$$key;; esac; \
	  espsecure verify-signature --version 2 --keyfile "$$key" firmware/$(BENCH_BUILD)/esp_sr.bin > /dev/null \
	  || { echo "firmware/$(BENCH_BUILD)/esp_sr.bin is not signed with the key sdkconfig.secrets names"; exit 1; }
	$(SEND_RELEASE) send FIRMWARE $(RELEASE_CHIP) $(BOARD) $(CURDIR)/firmware/$(BENCH_BUILD)/esp_sr.bin \
	  --commit $$(git rev-parse HEAD) --version $(FW_VERSION) $(if $(NOTE),--note "$(NOTE)")

release-token: ## Give this machine its token for sending releases, once, in worker/.env, and print its line for the api's RELEASE_PUBLISHERS
	@test -f worker/.env || { echo "copy worker/.env.example to worker/.env and fill it first"; exit 1; }
	@$(SEND_RELEASE) token .env

##@ Recording sessions (KEHOACH 4.6)

# make session reads where to listen and where raw/ lives from host/.env, like srhost.config.
STREAM_PORT = $(shell sed -n 's/^SRHOST_STREAM_PORT=//p' host/.env 2>/dev/null)
DATA_ROOT = $(shell sed -n 's/^SRPIPE_DATA_ROOT=//p' host/.env 2>/dev/null)
PCM_SHIFT ?= 16
PLAN_FW ?= capture@$(shell git describe --always --tags)

.PHONY: session session-plan stream-record
# The LAN cannot reach WSL in NAT mode; a port Docker Desktop publishes on Windows it can (KEHOACH 4.6).
# The board waits in its bootloader until the receiver listens, so a session starts at seq 0 of one boot.
session: ## Record a labelled session: ARGS="--kind probe --room home --fw <ver+sha> --pcm-shift 16"
	@test -f host/.env || { echo "copy host/.env.example to host/.env and fill it"; exit 1; }
	@docker rm -f sr-session >/dev/null 2>&1 || true
	python -m esptool --chip esp32s3 -p $(PORT) --after no-reset chip-id >/dev/null
	@( for i in $$(seq 60); do docker logs sr-session 2>&1 | grep -q recording && break; sleep 1; done; \
	   python -m esptool --chip esp32s3 -p $(PORT) run >/dev/null && echo "board released on $(PORT)" ) &
	docker run --rm $$([ -t 0 ] && echo -it) --name sr-session --user $$(id -u):$$(id -g) --env-file host/.env \
	  -e PYTHONPATH=/repo/host/src -p $(STREAM_PORT):$(STREAM_PORT) \
	  -v "$(CURDIR)":/repo -v "$(DATA_ROOT)":"$(DATA_ROOT)" \
	  python:3.12-slim python -m srhost.session $(ARGS)

# A board with no reset line keeps running: start its stream by hand once this listens (KEHOACH 7.4).
stream-record: ## Record what the board streams into OUT=<dir under the data root> for SECONDS=<n>
	@test -n "$(OUT)" && test -n "$(SECONDS)" || { echo "usage: make stream-record OUT=<dir> SECONDS=<n>"; exit 1; }
	docker run --rm --name sr-stream --user $$(id -u):$$(id -g) --env-file host/.env \
	  -e PYTHONPATH=/repo/host/src -p $(STREAM_PORT):$(STREAM_PORT) \
	  -v "$(CURDIR)":/repo -v "$(DATA_ROOT)":"$(DATA_ROOT)" \
	  python:3.12-slim python -m srhost.stream_rx --out "$(DATA_ROOT)/$(OUT)" --duration-s $(SECONDS)

session-plan: ## Record a script of host/plans in turn: PLAN=host/plans/<x>.tsv ROOM=<room> [SPK=spk_001 CONSENT=C001]
	@test -f "$(PLAN)" && test -n "$(ROOM)" || { echo "usage: make session-plan PLAN=host/plans/<x>.tsv ROOM=<room> [SPK= CONSENT=]"; exit 1; }
	@if grep -q '{spk}' "$(PLAN)" && [ -z "$(SPK)" -o -z "$(CONSENT)" ]; then echo "$(PLAN) has a speaker: give SPK and CONSENT"; exit 1; fi
	@n=0; grep -v '^#' "$(PLAN)" | sed -e 's/{spk}/$(SPK)/g' -e 's/{consent}/$(CONSENT)/g' | \
	while IFS='	' read -r say args; do \
	  n=$$((n + 1)); printf '\n[%d] %s\n    Enter: record, s: skip, q: stop > ' "$$n" "$$say"; read ans < /dev/tty; \
	  case "$$ans" in s) continue;; q) break;; esac; \
	  $(MAKE) --no-print-directory session \
	    ARGS="--room $(ROOM) --fw $(PLAN_FW) --pcm-shift $(PCM_SHIFT) $$args" < /dev/tty || exit 1; \
	done
endif
