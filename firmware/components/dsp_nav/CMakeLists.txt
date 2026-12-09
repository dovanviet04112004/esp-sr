idf_component_register(
    SRCS "src/attitude.c" "src/steps.c" "src/motion.c" "src/fuse.c" "src/dsp_nav.c"
    INCLUDE_DIRS "include"
    PRIV_INCLUDE_DIRS "priv_include"
    REQUIRES common
)
# Every float step rounds once, as in srpipe.dsp.nav, so the C matches it bit for bit (KEHOACH 3.20).
target_compile_options(${COMPONENT_LIB} PRIVATE -ffp-contract=off)
# A dsp_* frame stays under 1 KB, so the tasks calling it keep small stacks (FREERTOS 5.2).
target_compile_options(${COMPONENT_LIB} PRIVATE -Werror=stack-usage=1024)
