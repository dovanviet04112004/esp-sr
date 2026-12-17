set(srcs "")
if(CONFIG_APP_JOURNAL_ENABLE)
    list(APPEND srcs "src/svc_voice.c")
endif()

idf_component_register(
    SRCS ${srcs}
    INCLUDE_DIRS "include"
    REQUIRES common
    PRIV_REQUIRES drv_sd esp_timer mbedtls net_mqtt
)
