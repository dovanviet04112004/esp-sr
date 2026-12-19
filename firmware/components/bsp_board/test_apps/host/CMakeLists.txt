# bsp_board's pure press counter on the host with plain CMake (KEHOACH 4.5.7).
cmake_minimum_required(VERSION 3.16)
project(bsp_board_host C)

set(BOARD "${CMAKE_CURRENT_LIST_DIR}/../..")
add_executable(bsp_board_host main/test_press_host.c "${BOARD}/src/press.c")
target_include_directories(bsp_board_host PRIVATE "${BOARD}/include" "${BOARD}/../common/include")
set_target_properties(bsp_board_host PROPERTIES C_STANDARD 17 C_EXTENSIONS ON)
target_compile_options(bsp_board_host PRIVATE -Wall -Wextra -Werror)
