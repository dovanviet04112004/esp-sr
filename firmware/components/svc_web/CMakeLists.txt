set(srcs "")
if(CONFIG_APP_WEB_ENABLE)
    list(APPEND srcs "src/svc_web.c" "src/captive_dns.c")
endif()

idf_component_register(
    SRCS ${srcs}
    INCLUDE_DIRS "include"
    REQUIRES common
    PRIV_REQUIRES drv_sd esp_http_server esp_netif esp_timer lwip net_mqtt net_wifi
)

if(CONFIG_APP_WEB_ENABLE)
    # Served compressed (KEHOACH 10.7); mtime 0 so a rebuild of the same page gives the same bytes.
    idf_build_get_property(python PYTHON)
    set(page_src "${COMPONENT_DIR}/www/index.html")
    set(page_gz "${CMAKE_CURRENT_BINARY_DIR}/index.html.gz")
    add_custom_command(
        OUTPUT ${page_gz}
        COMMAND ${python} -c "import gzip, sys; open(sys.argv[2], 'wb').write(gzip.compress(open(sys.argv[1], 'rb').read(), 9, mtime=0))" ${page_src} ${page_gz}
        DEPENDS ${page_src}
        VERBATIM)
    add_custom_target(svc_web_page DEPENDS ${page_gz})
    target_add_binary_data(${COMPONENT_LIB} ${page_gz} BINARY DEPENDS svc_web_page)
endif()
