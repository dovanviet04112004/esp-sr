cmake_minimum_required(VERSION 3.16)

# The recovery app of KEHOACH 7.6 (ADR-0050): only the product's components it needs, from the product's tree.
set(EXTRA_COMPONENT_DIRS
    "${CMAKE_CURRENT_LIST_DIR}/../components/common"
    "${CMAKE_CURRENT_LIST_DIR}/../components/sys_storage"
    "${CMAKE_CURRENT_LIST_DIR}/../components/net_wifi"
    "${CMAKE_CURRENT_LIST_DIR}/../components/net_mqtt"
    "${CMAKE_CURRENT_LIST_DIR}/../components/net_ota")
set(COMPONENTS main)

set(PROJECT_VER "0.1.0")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(sr_recovery)
