set(srcs "")
if(CONFIG_APP_JOURNAL_ENABLE)
    list(APPEND srcs "src/svc_journal.c" "src/flow.c")
endif()

idf_component_register(
    SRCS ${srcs}
    INCLUDE_DIRS "include"
    REQUIRES common net_mqtt
    PRIV_REQUIRES ai_engine esp_timer svc_voice
)
