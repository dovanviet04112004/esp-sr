idf_component_register(
    SRCS "src/net_mqtt.c"
    INCLUDE_DIRS "include"
    REQUIRES common espressif__cjson sys_storage
    PRIV_REQUIRES espressif__mqtt esp_rom esp_netif
)
