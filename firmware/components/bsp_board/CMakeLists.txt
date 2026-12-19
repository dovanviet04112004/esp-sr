idf_component_register(
    SRCS "src/bsp_board.c" "src/press.c"
    INCLUDE_DIRS "include"
    REQUIRES common esp_driver_gpio
    PRIV_REQUIRES esp_timer
)
