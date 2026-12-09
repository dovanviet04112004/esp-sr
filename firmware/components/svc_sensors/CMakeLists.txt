set(srcs "")
if(CONFIG_APP_SENSORS_ENABLE)
    list(APPEND srcs "src/svc_sensors.c" "src/navlog.c" "src/track.c")
endif()

idf_component_register(
    SRCS ${srcs}
    INCLUDE_DIRS "include"
    REQUIRES common net_mqtt
    PRIV_REQUIRES drv_gps drv_i2c drv_ir drv_sd dsp_nav esp_timer sys_time
)
