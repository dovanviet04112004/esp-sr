idf_component_register(
    SRCS "recovery_main.c" "setup.c"
    EMBED_TXTFILES "setup.html"
    REQUIRES common sys_storage net_wifi net_mqtt net_ota esp_app_format esp_system esp_http_server esp_timer
)
