# ai_engine on the host with plain CMake: the C++ sources behind the C facade, called from a C test over the
# ESP-IDF header shims of dsp_spec's host test (KEHOACH 4.5.7); and the kws, ctc and rnnt decisions, speaker scoring, pitch and detect decoding and wake scoring against contracts/golden through
# the parity comparators, alone with AI_ENGINE_HOST_PARITY_ONLY, which needs no OpenSSL (make parity-host).
cmake_minimum_required(VERSION 3.16)
project(ai_engine_host C CXX)
option(AI_ENGINE_HOST_PARITY_ONLY "Build the golden runner alone" OFF)

set(FIRMWARE "${CMAKE_CURRENT_LIST_DIR}/../../../..")
set(ENGINE "${FIRMWARE}/components/ai_engine")
set(PARITY "${FIRMWARE}/test_apps/parity/main")
set(REPORT "${FIRMWARE}/test_apps/components/test_report")
add_executable(ai_engine_parity_host main/parity_host.c "${ENGINE}/src/command_kws/decide.c"
    "${ENGINE}/src/command_ctc/ctc_score.c" "${ENGINE}/src/command_rnnt/rnnt_search.c" "${ENGINE}/src/speaker/score.c"
    "${ENGINE}/src/pitch/decode.c" "${PARITY}/parity_common.c" "${PARITY}/parity_command_kws.c"
    "${PARITY}/parity_command_ctc.c" "${PARITY}/parity_command_rnnt.c" "${PARITY}/parity_speaker.c"
    "${PARITY}/parity_pitch_decode.c" "${ENGINE}/src/wake/score.c" "${PARITY}/parity_wake_score.c" "${ENGINE}/src/ns_gtcrn/gtcrn.c" "${PARITY}/parity_ns_gtcrn.c"
    "${ENGINE}/src/ns_ulunas/ulunas.c" "${PARITY}/parity_ns_ulunas.c" "${REPORT}/test_report.c"
    "${ENGINE}/src/detect/decode.c" "${PARITY}/parity_detect_decode.c")
target_include_directories(ai_engine_parity_host PRIVATE
    "${ENGINE}/src" "${ENGINE}/include" "${FIRMWARE}/components/dsp_afe/include" "${FIRMWARE}/components/common/include"
    "${FIRMWARE}/components/dsp_spec/include"
    "${FIRMWARE}/components/dsp_spec/test_apps/host/shim" "${PARITY}" "${REPORT}/include")
set_target_properties(ai_engine_parity_host PROPERTIES C_STANDARD 17 C_EXTENSIONS ON)
target_compile_options(ai_engine_parity_host PRIVATE -Wall -Wextra -Werror)
# The ctc decision matches its mirror rounding for rounding: no multiply-add fused into one rounding (KEHOACH 3.12).
set_source_files_properties("${ENGINE}/src/command_ctc/ctc_score.c" "${ENGINE}/src/command_rnnt/rnnt_search.c"
    "${ENGINE}/src/speaker/score.c" "${ENGINE}/src/pitch/decode.c" "${ENGINE}/src/wake/score.c"
    "${ENGINE}/src/detect/decode.c" "${ENGINE}/src/ns_gtcrn/gtcrn.c" "${ENGINE}/src/ns_ulunas/ulunas.c" PROPERTIES COMPILE_OPTIONS "-ffp-contract=off")
target_link_libraries(ai_engine_parity_host PRIVATE m)
if(AI_ENGINE_HOST_PARITY_ONLY)
    return()
endif()

find_package(OpenSSL REQUIRED COMPONENTS Crypto)
add_executable(ai_engine_host main/test_ai_engine_host.c main/fake_storage.c main/image_probe.cpp main/speaker_stub.cpp
    "${ENGINE}/src/core/engine.cpp" "${ENGINE}/src/core/model_image.cpp" "${ENGINE}/src/ns/ns.cpp"
    "${ENGINE}/src/command/command.cpp" "${ENGINE}/src/synth/synth.cpp" "${ENGINE}/src/vad/vad.cpp")
target_include_directories(ai_engine_host PRIVATE
    "${ENGINE}/include" "${ENGINE}/src" "${FIRMWARE}/components/dsp_afe/include"
    "${FIRMWARE}/components/dsp_spec/include" "${FIRMWARE}/components/common/include"
    "${FIRMWARE}/components/sys_storage/include"
    "${CMAKE_CURRENT_LIST_DIR}/shim" "${FIRMWARE}/components/dsp_spec/test_apps/host/shim")
target_link_libraries(ai_engine_host PRIVATE OpenSSL::Crypto)
set_target_properties(ai_engine_host PROPERTIES C_STANDARD 17 CXX_STANDARD 20 CXX_EXTENSIONS OFF)
# The toolchain's C library maps _Static_assert onto static_assert for C++; glibc leaves it to C.
target_compile_definitions(ai_engine_host PRIVATE $<$<COMPILE_LANGUAGE:CXX>:_Static_assert=static_assert>)
target_compile_options(ai_engine_host PRIVATE -Wall -Wextra -Werror $<$<COMPILE_LANGUAGE:CXX>:-fno-exceptions -fno-rtti>)

# Each hand-written ns net's glue: its image entry loads, and ai_engine_ns_ops() gives its golden gains (KEHOACH 3.9).
foreach(net gtcrn ulunas)
    add_executable(ai_engine_ns_host_${net} main/ns_host.c main/fake_storage.c main/speaker_stub.cpp
        "${ENGINE}/src/core/engine.cpp" "${ENGINE}/src/core/model_image.cpp" "${ENGINE}/src/ns_${net}/ns.cpp"
        "${ENGINE}/src/ns_${net}/${net}.c" "${ENGINE}/src/command/command.cpp" "${ENGINE}/src/synth/synth.cpp"
        "${ENGINE}/src/vad/vad.cpp")
    target_include_directories(ai_engine_ns_host_${net} PRIVATE
        "${ENGINE}/include" "${ENGINE}/src" "${FIRMWARE}/components/dsp_afe/include"
        "${FIRMWARE}/components/dsp_spec/include" "${FIRMWARE}/components/common/include"
        "${FIRMWARE}/components/sys_storage/include" "${PARITY}"
        "${CMAKE_CURRENT_LIST_DIR}/shim" "${FIRMWARE}/components/dsp_spec/test_apps/host/shim")
    target_compile_definitions(ai_engine_ns_host_${net} PRIVATE NS_HOST_ENTRY="ns_${net}"
        $<$<COMPILE_LANGUAGE:CXX>:_Static_assert=static_assert>)
    target_link_libraries(ai_engine_ns_host_${net} PRIVATE OpenSSL::Crypto m)
    set_target_properties(ai_engine_ns_host_${net} PROPERTIES C_STANDARD 17 CXX_STANDARD 20 CXX_EXTENSIONS OFF)
    target_compile_options(ai_engine_ns_host_${net} PRIVATE -Wall -Wextra -Werror
        $<$<COMPILE_LANGUAGE:CXX>:-fno-exceptions -fno-rtti>)
    set_source_files_properties("${ENGINE}/src/ns_${net}/${net}.c" TARGET_DIRECTORY ai_engine_ns_host_${net}
        PROPERTIES COMPILE_OPTIONS "-ffp-contract=off")
endforeach()

# The plain C kernels with the S3's numbers, over the board's cases, for make ai-kernels (ADR-0045).
set(ESPDL "${ENGINE}/src/core/espdl")
set(UNIT "${ENGINE}/test_apps/unit/main")
file(GLOB kernels_c "${ESPDL}/kernels/*.c")
add_executable(ai_engine_kernels_host main/kernels_host.cpp "${UNIT}/kernel_cases_c.cpp" ${kernels_c})
target_include_directories(ai_engine_kernels_host PRIVATE
    "${ENGINE}/src" "${UNIT}" "${ESPDL}/kernels/impl/c" "${ESPDL}/chip/esp32s3")
target_link_libraries(ai_engine_kernels_host PRIVATE OpenSSL::Crypto)
set_target_properties(ai_engine_kernels_host PROPERTIES C_STANDARD 17 CXX_STANDARD 20 CXX_EXTENSIONS OFF)
target_compile_options(ai_engine_kernels_host PRIVATE -Wall -Wextra -Werror -ffp-contract=off
    $<$<COMPILE_LANGUAGE:CXX>:-fno-exceptions -fno-rtti>)
