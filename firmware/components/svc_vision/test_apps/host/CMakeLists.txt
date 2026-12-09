# svc_vision's pure picture check against contracts/golden/photo_quality through its parity comparator, on the host
# with plain CMake (KEHOACH 4.5.7, make parity-host).
cmake_minimum_required(VERSION 3.16)
project(svc_vision_host C)

set(FIRMWARE "${CMAKE_CURRENT_LIST_DIR}/../../../..")
set(VISION "${FIRMWARE}/components/svc_vision")
set(PARITY "${FIRMWARE}/test_apps/parity/main")
set(REPORT "${FIRMWARE}/test_apps/components/test_report")
add_executable(svc_vision_host main/parity_host.c "${VISION}/src/quality.c" "${PARITY}/parity_common.c"
    "${PARITY}/parity_photo_quality.c" "${REPORT}/test_report.c")
target_include_directories(svc_vision_host PRIVATE "${VISION}/include" "${PARITY}" "${REPORT}/include")
set_target_properties(svc_vision_host PROPERTIES C_STANDARD 17 C_EXTENSIONS ON)
target_compile_options(svc_vision_host PRIVATE -Wall -Wextra -Werror)
target_link_libraries(svc_vision_host PRIVATE m)
