// GENERATED FILE - DO NOT EDIT.
// Source: contracts/features.yaml
// Regenerate: python3 tools/gen_contracts.py
#pragma once

#include "sdkconfig.h"

// The keys this build reports in up/status, in the contract's order.
static const char *const GEN_FEATURES[] = {
    "voice",
#if defined(CONFIG_APP_CAMERA_ENABLE)
    "camera",
#endif
#if defined(CONFIG_APP_SENSORS_ENABLE)
    "sensors",
#endif
#if defined(CONFIG_APP_SPEAKER_ENABLE)
    "speaker",
#endif
#if defined(CONFIG_APP_WEB_ENABLE)
    "board_page",
#endif
#if defined(CONFIG_APP_WEB_ENABLE) && defined(CONFIG_APP_CAMERA_ENABLE)
    "samples",
#endif
#if defined(CONFIG_APP_OTA_ENABLE)
    "ota",
#endif
#if defined(CONFIG_APP_JOURNAL_ENABLE)
    "activities",
#endif
};
#define GEN_FEATURE_COUNT (sizeof(GEN_FEATURES) / sizeof(GEN_FEATURES[0]))
