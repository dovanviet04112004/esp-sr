#include "app_boot.h"
#include "app_health.h"

#include <inttypes.h>
#include <math.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "ai_engine.h"
#include "app_events.h"
#include "app_wiring.h"
#include "bsp_board.h"
#include "drv_audio.h"
#include "drv_camera.h"
#include "drv_sd.h"
#include "esp_app_desc.h"
#include "esp_check.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "gen_afe.h"
#include "gen_grid.h"
#include "gen_topics.h"
#include "gen_vision.h"
#include "lang_vi.h"
#include "net_mqtt.h"
#include "sdkconfig.h"
#include "svc_front.h"
#include "storage_format.h"
#include "svc_capture.h"
#include "svc_listen.h"
#include "svc_note.h"
#include "svc_outbox.h"
#include "svc_report.h"
#include "svc_sensors.h"
#include "svc_speak.h"
#include "svc_vision.h"
#include "sys_storage.h"
#include "sys_time.h"

#define DMA_DESC_NUM 8 // 128 ms of hops outlasts one flash erase (KEHOACH 5.5)
#define MODEL_SLOT 0   // models_0, the one model partition (KEHOACH 6.1)
#define VISION_LABEL "vision_0"
#define TZ_BYTES 32 // a POSIX TZ such as ICT-7, with room for DST rules

#define APP_SEED_VER GEN_AFE_VERSION // raised in afe.yaml when a seed changes (KEHOACH 6.2)

_Static_assert(sizeof(((dsp_afe_calib_t *)0)->balance) == STORAGE_CALIB_BAL_BYTES,
               "calib/bal is the balance table");
_Static_assert(sizeof(((command_set_t *)0)->commands) / sizeof(((command_set_t *)0)->commands[0]) <=
                   AI_ENGINE_COMMANDS_MAX,
               "a parsed set's names fit the arrays app_boot_commands fills (KEHOACH 4.5.5)");

#if CONFIG_APP_SPEAKER_ENABLE
#define SPEAKER_FITTED true
#else
#define SPEAKER_FITTED false
#endif

#if CONFIG_APP_MIC_COUNT == 2
#define MIC_SLOTS DRV_AUDIO_MICS_BOTH
#elif CONFIG_APP_MIC_SLOT_RIGHT
#define MIC_SLOTS DRV_AUDIO_MICS_RIGHT
#else
#define MIC_SLOTS DRV_AUDIO_MICS_LEFT
#endif

static const char *TAG = "app_boot";

static void log_heap(const char *step)
{
    ESP_LOGI(TAG, "%-8s internal %u B free, %u B largest block; psram %u B free", step,
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
}

// A value out of range would stop its module's init at every boot, with no console up yet to fix it.
static uint8_t pcm_shift(void)
{
    uint8_t shift = 0;
    if (sys_storage_get_u8(STORAGE_NS_CALIB, STORAGE_KEY_PCM_SHIFT, &shift) == ESP_OK &&
        shift >= DRV_AUDIO_PCM_SHIFT_MIN && shift <= DRV_AUDIO_PCM_SHIFT_MAX) {
        return shift;
    }
    ESP_LOGW(TAG, "calib/pcm_shift absent or out of %d..%d, using %d", DRV_AUDIO_PCM_SHIFT_MIN,
             DRV_AUDIO_PCM_SHIFT_MAX, CONFIG_APP_PCM_SHIFT_FALLBACK);
    return CONFIG_APP_PCM_SHIFT_FALLBACK;
}

// ai_engine reads the kws keys while it loads, so the seeds go first.
static void seed_operating(void)
{
    const sys_storage_seed_t seeds[] = {
        {STORAGE_NS_AFE, STORAGE_KEY_NS_FLOOR_DB, SYS_STORAGE_I8, lrintf(GEN_AFE_NS_FLOOR_DB)},
        {STORAGE_NS_AFE, STORAGE_KEY_AGC_TARGET_DBFS, SYS_STORAGE_I8, lrintf(GEN_AFE_AGC_TARGET_DBFS)},
        {STORAGE_NS_AFE, STORAGE_KEY_VAD_MODE, SYS_STORAGE_U8, GEN_AFE_VAD_AGGRESSIVENESS},
        {STORAGE_NS_AFE, STORAGE_KEY_NS_ENGINE, SYS_STORAGE_U8, GEN_AFE_NS_ENGINE},
        {STORAGE_NS_AFE, STORAGE_KEY_VAD_ENGINE, SYS_STORAGE_U8, GEN_AFE_VAD_ENGINE},
    };
    const esp_err_t err = sys_storage_seed(APP_SEED_VER, seeds, sizeof(seeds) / sizeof(seeds[0]));
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "seeds not written (%s), falling back to afe.yaml and Kconfig", esp_err_to_name(err));
    }
}

// Both dB keys of NVS afe are levels under full scale, as dsp_afe takes them.
static float afe_i8(const char *key, float fallback)
{
    int8_t value = 0;
    if (sys_storage_get_i8(STORAGE_NS_AFE, key, &value) != ESP_OK) { return fallback; }
    if (value <= 0) { return (float)value; }
    ESP_LOGW(TAG, "afe/%s %d dB is over full scale, using %.0f", key, value, (double)fallback);
    return fallback;
}

static uint8_t ns_engine(void)
{
    uint8_t engine = 0;
    if (sys_storage_get_u8(STORAGE_NS_AFE, STORAGE_KEY_NS_ENGINE, &engine) != ESP_OK) {
        return GEN_AFE_NS_ENGINE;
    }
    if (engine <= 1) { return engine; }
    ESP_LOGW(TAG, "afe/ns_engine %u is neither the floor nor the net, using %d", (unsigned)engine,
             GEN_AFE_NS_ENGINE);
    return GEN_AFE_NS_ENGINE;
}

static uint8_t vad_engine(void)
{
    uint8_t engine = 0;
    if (sys_storage_get_u8(STORAGE_NS_AFE, STORAGE_KEY_VAD_ENGINE, &engine) != ESP_OK) {
        return GEN_AFE_VAD_ENGINE;
    }
    if (engine <= 1) { return engine; }
    ESP_LOGW(TAG, "afe/vad_engine %u is neither the GMM nor the net, using %d", (unsigned)engine,
             GEN_AFE_VAD_ENGINE);
    return GEN_AFE_VAD_ENGINE;
}

static uint8_t vad_mode(void)
{
    static const float local_threshold[] = GEN_AFE_VAD_LOCAL_THRESHOLD;
    uint8_t mode = 0;
    if (sys_storage_get_u8(STORAGE_NS_AFE, STORAGE_KEY_VAD_MODE, &mode) != ESP_OK) {
        return GEN_AFE_VAD_AGGRESSIVENESS;
    }
    if (mode < sizeof(local_threshold) / sizeof(local_threshold[0])) { return mode; }
    ESP_LOGW(TAG, "afe/vad_mode %u has no thresholds in afe.yaml, using %d", (unsigned)mode,
             GEN_AFE_VAD_AGGRESSIVENESS);
    return GEN_AFE_VAD_AGGRESSIVENESS;
}

// Without a balance table of this format the chain runs without balance, which a board never calibrated
// needs.
static const dsp_afe_calib_t *load_calib(void)
{
    static dsp_afe_calib_t calib;
    uint32_t version = 0;
    uint32_t at = 0;
    if (sys_storage_get_u32(STORAGE_NS_CALIB, STORAGE_KEY_BAL_VER, &version) != ESP_OK ||
        version != STORAGE_CALIB_BAL_VERSION ||
        sys_storage_get_blob(STORAGE_NS_CALIB, STORAGE_KEY_BAL, calib.balance, sizeof(calib.balance)) !=
            ESP_OK) {
        ESP_LOGW(TAG, "calib/bal absent or of another format, running without balance");
        return NULL;
    }
    if (sys_storage_get_u32(STORAGE_NS_CALIB, STORAGE_KEY_AEC_DELAY, &calib.aec_delay_samples) != ESP_OK) {
        calib.aec_delay_samples = 0;
    }
    // dsp_afe refuses one past its limit, and the front end is what app_boot cannot go on without.
    if (calib.aec_delay_samples > GEN_AFE_AEC_BULK_DELAY_MAX) {
        ESP_LOGW(TAG, "calib/aec_delay %" PRIu32 " past %d samples, running at 0", calib.aec_delay_samples,
                 GEN_AFE_AEC_BULK_DELAY_MAX);
        calib.aec_delay_samples = 0;
    }
    (void)sys_storage_get_u32(STORAGE_NS_CALIB, STORAGE_KEY_BAL_AT, &at);
    ESP_LOGI(TAG, "calib/bal version %" PRIu32 ", written at %" PRIu32 ", aec delay %" PRIu32 " samples",
             version, at, calib.aec_delay_samples);
    return &calib;
}

// The image brings the threshold chosen for its wake; SET_CONFIG wins until the suggested one changes or the
// key is gone (KEHOACH 6.2).
static void seed_wake(uint16_t suggested)
{
    uint16_t seeded = 0, held = 0;
    if (sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_WAKE_SEED, &seeded) == ESP_OK &&
        seeded == suggested && sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_WAKE_TH, &held) == ESP_OK) {
        return;
    }
    esp_err_t err = sys_storage_set_u16(STORAGE_NS_KWS, STORAGE_KEY_WAKE_TH, suggested);
    if (err == ESP_OK) { err = sys_storage_set_u16(STORAGE_NS_KWS, STORAGE_KEY_WAKE_SEED, suggested); }
    ESP_LOGI(TAG, "wake threshold %u seeded: %s", (unsigned)suggested, esp_err_to_name(err));
}

// The image brings the triple chosen for its command; SET_CONFIG wins until the suggested triple changes or a
// key is gone (KEHOACH 6.2).
static void seed_thresholds(void)
{
    static const char *const keys[] = {STORAGE_KEY_CMD_REJECT, STORAGE_KEY_CMD_MARGIN,
                                       STORAGE_KEY_CMD_SYLLABLE};
    uint16_t suggested[] = {CONFIG_SVC_LISTEN_CMD_REJECT_PERMILLE, CONFIG_SVC_LISTEN_CMD_MARGIN_PERMILLE,
                            CONFIG_SVC_LISTEN_CMD_SYLLABLE_PERMILLE};
    uint16_t wake = CONFIG_SVC_LISTEN_WAKE_PERMILLE;
    sys_storage_models_t models;
    if (sys_storage_map_models(MODEL_SLOT, &models) == ESP_OK) {
        app_health_note_models((const uint8_t *)models.header);
        if (models.header->wake_th_permille != 0) { wake = models.header->wake_th_permille; }
        if (models.header->cmd_reject_permille != 0) {
            suggested[0] = models.header->cmd_reject_permille;
            suggested[1] = models.header->cmd_margin_permille;
        }
        if (models.header->cmd_syllable_permille != 0) {
            suggested[2] = models.header->cmd_syllable_permille;
        }
        sys_storage_unmap_models(&models);
    }
    seed_wake(wake);
    uint16_t seeded[3] = {0}, held = 0;
    bool kept =
        sys_storage_get_blob(STORAGE_NS_KWS, STORAGE_KEY_CMD_SEEDS, seeded, sizeof(seeded)) == ESP_OK &&
        memcmp(seeded, suggested, sizeof(seeded)) == 0;
    for (size_t k = 0; kept && k < 3; k++) {
        kept = sys_storage_get_u16(STORAGE_NS_KWS, keys[k], &held) == ESP_OK;
    }
    if (kept) { return; }
    esp_err_t err = ESP_OK;
    for (size_t k = 0; err == ESP_OK && k < 3; k++) {
        err = sys_storage_set_u16(STORAGE_NS_KWS, keys[k], suggested[k]);
    }
    if (err == ESP_OK) {
        err = sys_storage_set_blob(STORAGE_NS_KWS, STORAGE_KEY_CMD_SEEDS, suggested, sizeof(suggested));
    }
    ESP_LOGI(TAG, "command thresholds %u, %u, %u seeded: %s", (unsigned)suggested[0], (unsigned)suggested[1],
             (unsigned)suggested[2], esp_err_to_name(err));
}

static void load_models(void)
{
    const esp_err_t err = ai_engine_load(MODEL_SLOT);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "no models in " STORAGE_MODEL_LABEL_SLOT0 " (%s), running without them",
                 esp_err_to_name(err));
        return;
    }
    xEventGroupSetBits(app_wiring()->system, APP_BIT_MODELS_OK);
}

svc_listen_commands_t app_boot_commands(const command_set_t *set, const char **texts, const char **ids)
{
    for (uint16_t c = 0; c < set->commands_count; c++) {
        texts[c] = set->commands[c].text;
        ids[c] = set->commands[c].id;
    }
    return (svc_listen_commands_t){
        .texts = texts, .ids = ids, .n_commands = set->commands_count, .version = set->version};
}

static esp_err_t listen_to(const command_set_t *set)
{
    // Two pointers a command outgrow the main task's stack; svc_listen copies what it keeps of them.
    const char **names = heap_caps_malloc(2 * AI_ENGINE_COMMANDS_MAX * sizeof(*names), MALLOC_CAP_SPIRAM);
    if (names == NULL) { return ESP_ERR_NO_MEM; }
    svc_listen_config_t cfg = {
        .commands = app_boot_commands(set, names, names + AI_ENGINE_COMMANDS_MAX),
        .dialects = LANG_VI_DIALECT_ALL,
        .reject_permille = CONFIG_SVC_LISTEN_CMD_REJECT_PERMILLE,
        .margin_permille = CONFIG_SVC_LISTEN_CMD_MARGIN_PERMILLE,
        .syllable_permille = CONFIG_SVC_LISTEN_CMD_SYLLABLE_PERMILLE,
        .wake_permille = CONFIG_SVC_LISTEN_WAKE_PERMILLE,
        .enrol_window_s = CONFIG_SVC_LISTEN_ENROL_WINDOW_S,
        .vad_engine = vad_engine(),
    };
    (void)sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_CMD_REJECT, &cfg.reject_permille);
    (void)sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_CMD_MARGIN, &cfg.margin_permille);
    (void)sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_CMD_SYLLABLE, &cfg.syllable_permille);
    (void)sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_WAKE_TH, &cfg.wake_permille);
    const esp_err_t err = svc_listen_init(&cfg);
    heap_caps_free(names);
    if (err == ESP_OK && ai_engine_has(AI_ENGINE_MODEL_WAKE)) {
        ESP_LOGI(TAG,
                 "listening: after the wake at %u permille, delta1 %u, delta2 %u, delta3 %u (KEHOACH 5.4)",
                 (unsigned)cfg.wake_permille, (unsigned)cfg.reject_permille, (unsigned)cfg.margin_permille,
                 (unsigned)cfg.syllable_permille);
    } else if (err == ESP_OK) {
        ESP_LOGI(TAG, "listening: every utterance vad finds, delta1 %u, delta2 %u, delta3 %u (KEHOACH 5.4)",
                 (unsigned)cfg.reject_permille, (unsigned)cfg.margin_permille,
                 (unsigned)cfg.syllable_permille);
    }
    return err;
}

static void start_listener(void)
{
    if (!ai_engine_has(AI_ENGINE_MODEL_COMMAND)) {
        ESP_LOGW(TAG, "no command in the models, not listening");
        return;
    }
    char *text = heap_caps_malloc(NET_MQTT_COMMANDS_TEXT_BYTES, MALLOC_CAP_SPIRAM);
    command_set_t *set = heap_caps_malloc(sizeof(*set), MALLOC_CAP_SPIRAM);
    size_t len = 0;
    esp_err_t err = text != NULL && set != NULL ? sys_storage_read_file(STORAGE_PATH_COMMANDS, text,
                                                                        NET_MQTT_COMMANDS_TEXT_BYTES, &len)
                                                : ESP_ERR_NO_MEM;
    if (err == ESP_OK) { err = net_mqtt_parse_command_set(text, len, set); }
    if (err == ESP_OK) { err = listen_to(set); }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "%s: not listening (%s)", STORAGE_PATH_COMMANDS, esp_err_to_name(err));
    }
    heap_caps_free(text);
    heap_caps_free(set);
}

#if CONFIG_APP_CAMERA_ENABLE
static void start_clock(void)
{
    char tz[TZ_BYTES];
    if (sys_storage_get_str(STORAGE_NS_DEVICE, STORAGE_KEY_TZ, tz, sizeof(tz)) != ESP_OK) {
        snprintf(tz, sizeof(tz), "%s", GEN_VISION_CLOCK_TZ);
    }
    const esp_err_t err = sys_time_init(tz);
    if (err != ESP_OK) { ESP_LOGW(TAG, "card file dates in UTC: %s", esp_err_to_name(err)); }
}

// Ahead of every task, as detect's build needs; a piece that fails leaves the listener running
// (KEHOACH 3.18).
static void start_vision(void)
{
    start_clock();
    sys_storage_vision_t vision;
    if (sys_storage_map_vision(VISION_LABEL, &vision) == ESP_OK) {
        app_health_note_vision((const uint8_t *)vision.header);
        sys_storage_unmap_vision(&vision);
    }
    esp_err_t err = ai_engine_detect_load(VISION_LABEL);
    if (err != ESP_OK) { ESP_LOGW(TAG, "no detect: %s", esp_err_to_name(err)); }
    log_heap("detect");
    err = drv_camera_init();
    if (err != ESP_OK) { ESP_LOGE(TAG, "no camera: %s", esp_err_to_name(err)); }
    app_health_note_part("camera", err == ESP_OK);
    log_heap("camera");
    err = drv_sd_init();
    if (err != ESP_OK) { ESP_LOGW(TAG, "no SD card: %s", esp_err_to_name(err)); }
    app_health_note_part("sd", err == ESP_OK);
    log_heap("sd");
    const svc_vision_config_t cfg = {
        .requests = app_wiring()->vision,
        .events = app_wiring()->event_up,
        .boot = sys_storage_boot_count(),
        .detect_priority = APP_DETECT_PRIORITY,
        .speak = app_wiring()->speak,
    };
    err = net_mqtt_chunks_init();
    if (err == ESP_OK) { err = svc_vision_init(&cfg); }
    if (err != ESP_OK) { ESP_LOGE(TAG, "no pictures: %s", esp_err_to_name(err)); }
    const svc_note_config_t note = {
        .hops = app_wiring()->note,
        .system = app_wiring()->system,
        .requests = app_wiring()->note_start,
        .results = app_wiring()->note_done,
        .speak = app_wiring()->speak,
        .boot = cfg.boot,
    };
    err = svc_note_init(&note);
    if (err != ESP_OK) { ESP_LOGE(TAG, "no voice notes: %s", esp_err_to_name(err)); }
    const svc_outbox_config_t outbox = {.acks = app_wiring()->ack, .boot = cfg.boot};
    err = svc_outbox_init(&outbox);
    if (err != ESP_OK) { ESP_LOGE(TAG, "nothing sent again from the card: %s", esp_err_to_name(err)); }
    const svc_capture_config_t capture = {
        .speak = app_wiring()->speak,
        .events = app_wiring()->event_up,
        .done = app_wiring()->sample_done,
        .boot = cfg.boot,
#if CONFIG_APP_SENSORS_ENABLE
        .sensors = svc_sensors_reading_at,
        .shutter = svc_sensors_shutter,
#endif
    };
    err = svc_capture_init(&capture);
    if (err != ESP_OK) { ESP_LOGE(TAG, "no capture records: %s", esp_err_to_name(err)); }
    log_heap("vision");
}
#endif

esp_err_t app_boot(void)
{
    ESP_RETURN_ON_ERROR(bsp_board_init(), TAG, "board");
    ESP_RETURN_ON_ERROR(sys_storage_init(), TAG, "storage");
    app_health_init();
    log_heap("storage");
    ESP_RETURN_ON_ERROR(app_wiring_init(), TAG, "wiring");
    log_heap("wiring");
    ESP_RETURN_ON_ERROR(net_mqtt_init(), TAG, "json arenas");
    const drv_audio_config_t audio = {
        .pcm_shift = pcm_shift(),
        .enable_tx = SPEAKER_FITTED,
        .dma_desc_num = DMA_DESC_NUM,
        .mics = MIC_SLOTS,
    };
    ESP_RETURN_ON_ERROR(drv_audio_init(&audio), TAG, "audio");
    log_heap("audio");
#if CONFIG_APP_SPEAKER_ENABLE
    const svc_speak_config_t speak = {
        .requests = app_wiring()->speak,
#if CONFIG_APP_CAMERA_ENABLE
        .read = drv_sd_read,
#endif
    };
    ESP_RETURN_ON_ERROR(svc_speak_init(&speak), TAG, "speak");
    uint8_t volume = 0;
    if (sys_storage_get_u8(STORAGE_NS_SPEAK, STORAGE_KEY_VOLUME, &volume) == ESP_OK) {
        svc_speak_set_volume(volume);
    }
#endif
    seed_operating();
    seed_thresholds();
    load_models();
    log_heap("models");
    const svc_front_config_t front = {
        .n_mics = CONFIG_APP_MIC_COUNT,
        .n_channels = drv_audio_channels(),
        .calib = load_calib(),
        .ns_floor_db = afe_i8(STORAGE_KEY_NS_FLOOR_DB, GEN_AFE_NS_FLOOR_DB),
        .agc_target_dbfs = afe_i8(STORAGE_KEY_AGC_TARGET_DBFS, GEN_AFE_AGC_TARGET_DBFS),
        .vad_aggressiveness = vad_mode(),
        .ns_net = ai_engine_ns_ops(),
        .ns_engine = ns_engine(),
    };
    ESP_RETURN_ON_ERROR(svc_front_init(&front), TAG, "front end");
    ESP_LOGI(TAG, "afe: ns %s (afe/ns_engine %u, net %s), floor %.0f dB, agc target %.0f dBFS, vad mode %u",
             svc_front_ns_engine() == 1 ? "net" : "floor", (unsigned)front.ns_engine,
             front.ns_net != NULL ? "built" : "absent", (double)front.ns_floor_db,
             (double)front.agc_target_dbfs, (unsigned)front.vad_aggressiveness);
    log_heap("front");
    start_listener();
    log_heap("listen");
#if CONFIG_APP_CAMERA_ENABLE
    start_vision();
#endif
#if CONFIG_APP_SENSORS_ENABLE
    const svc_sensors_config_t sensors = {
        .boot = sys_storage_boot_count(),
        .raw = app_wiring()->imu_raw,
        .card = app_wiring()->trk,
    };
    svc_sensors_init(&sensors);
    log_heap("sensors");
#endif
#if CONFIG_NET_STREAM_ENABLE
    const svc_report_stream_config_t stream = {.sb = app_wiring()->stream,
                                               .system = app_wiring()->system,
                                               .raw_channels = drv_audio_channels(),
                                               .n_mics = CONFIG_APP_MIC_COUNT};
    ESP_RETURN_ON_ERROR(svc_report_stream_init(&stream), TAG, "stream");
#endif

    char device_id[GEN_TOPIC_DEVICE_ID_MAX + 1];
    ESP_RETURN_ON_ERROR(sys_storage_device_id(device_id, sizeof(device_id)), TAG, "device id");
    ESP_LOGI(TAG, "esp-sr %s, grid 0x%08x, %s, boot %" PRIu32 ", %u mic(s), %u channel(s), speaker %s",
             esp_app_get_description()->version, (unsigned)GEN_GRID_HASH, device_id, sys_storage_boot_count(),
             (unsigned)CONFIG_APP_MIC_COUNT, (unsigned)drv_audio_channels(), SPEAKER_FITTED ? "on" : "off");
    return ESP_OK;
}
