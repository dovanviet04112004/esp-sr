idf_component_register(
    SRCS "src/net_ota.c"
    INCLUDE_DIRS "include"
    REQUIRES common sys_storage
    PRIV_REQUIRES esp_http_client mbedtls app_update
)
