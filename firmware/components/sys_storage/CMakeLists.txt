set(srcs "src/sys_storage.c")
if(CONFIG_SYS_STORAGE_OTA)
    list(APPEND srcs "src/ota.c")
endif()

idf_component_register(
    SRCS ${srcs}
    INCLUDE_DIRS "include"
    REQUIRES common
    PRIV_REQUIRES nvs_flash esp_partition joltwallet__littlefs esp_hw_support app_update bootloader_support mbedtls
)
