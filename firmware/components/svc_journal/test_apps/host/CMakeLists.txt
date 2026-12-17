# svc_journal's pure flow on the host with plain CMake (KEHOACH 4.5.7).
cmake_minimum_required(VERSION 3.16)
project(svc_journal_host C)

set(JOURNAL "${CMAKE_CURRENT_LIST_DIR}/../..")
add_executable(svc_journal_host main/test_flow_host.c "${JOURNAL}/src/flow.c")
target_include_directories(svc_journal_host PRIVATE "${JOURNAL}/include")
set_target_properties(svc_journal_host PROPERTIES C_STANDARD 17 C_EXTENSIONS ON)
target_compile_options(svc_journal_host PRIVATE -Wall -Wextra -Werror)
