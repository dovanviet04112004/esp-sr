set(srcs "src/svc_listen.c")
if(CONFIG_SVC_LISTEN_FRONT_FAR)
    list(APPEND srcs "src/front_far.c")
else()
    list(APPEND srcs "src/front_here.c")
endif()

idf_component_register(
    SRCS ${srcs}
    INCLUDE_DIRS "include"
    REQUIRES common lang_vi
    PRIV_REQUIRES ai_engine dsp_spec esp_hw_support esp_timer log sys_storage
)
