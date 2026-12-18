idf_component_register(
    SRCS "src/net_wifi.c" "src/captive_dns.c"
    INCLUDE_DIRS "include"
    REQUIRES common sys_storage
    PRIV_REQUIRES esp_wifi esp_netif esp_event esp_timer lwip mdns
)
