# dsp_nav against contracts/golden/nav through its parity comparator, on the host with plain CMake (KEHOACH 3.20,
# make parity-host).
cmake_minimum_required(VERSION 3.16)
project(dsp_nav_host C)

set(FIRMWARE "${CMAKE_CURRENT_LIST_DIR}/../../../..")
set(NAV "${FIRMWARE}/components/dsp_nav")
set(PARITY "${FIRMWARE}/test_apps/parity/main")
set(REPORT "${FIRMWARE}/test_apps/components/test_report")
add_executable(dsp_nav_host main/parity_host.c "${NAV}/src/attitude.c" "${NAV}/src/steps.c" "${NAV}/src/motion.c"
    "${NAV}/src/fuse.c" "${NAV}/src/dsp_nav.c" "${PARITY}/parity_common.c" "${PARITY}/parity_nav.c"
    "${REPORT}/test_report.c")
target_include_directories(dsp_nav_host PRIVATE "${NAV}/include" "${NAV}/priv_include" "${FIRMWARE}/components/common/include"
    "${FIRMWARE}/components/dsp_spec/test_apps/host/shim" "${PARITY}" "${REPORT}/include")
set_target_properties(dsp_nav_host PROPERTIES C_STANDARD 17 C_EXTENSIONS ON)
target_compile_options(dsp_nav_host PRIVATE -Wall -Wextra -Werror -ffp-contract=off)
target_link_libraries(dsp_nav_host PRIVATE m)
