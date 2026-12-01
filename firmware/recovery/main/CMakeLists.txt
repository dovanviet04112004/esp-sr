idf_component_register(
    SRCS "recovery_main.c"
    REQUIRES common sys_storage net_wifi net_mqtt net_ota esp_app_format esp_system
)
