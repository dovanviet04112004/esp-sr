/** Types that cross the queues of KEHOACH 5.3 and the eg_system bits; handles live in main/app_wiring.c.
 *  Only what can be declared without knowing any layer above L0 belongs here (KEHOACH 4.5.4 rule 2).
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "gen_grid.h"

#ifdef __cplusplus
extern "C" {
#endif

#define APP_EVT_ID_MAX_BYTES 33
#define APP_EVT_CODE_MAX_BYTES 33
#define APP_SPEAK_TEXT_MAX_BYTES 513
#define APP_SPEAK_CLIP_BYTES 33      // a WAV's path on the card, 32 characters
#define APP_SAMPLE_ID_BYTES 37       // device_cmd and capture sampleId, NUL included
#define APP_PIN_TRIES_MAX 5          // wrong settings PINs in a row that lock the page
#define APP_PIN_LOCKED_S 300         // how long that lock lasts
#define APP_ENTRY_CLASSES_MAX 4      // activity_set.schema.json's objects a picture
#define APP_WIFI_SSID_BYTES 32       // 802.11's longest SSID
#define APP_WIFI_PASSWORD_BYTES 64   // WPA2's longest key
#define APP_SPEAKERS_MAX 8           // speaker_set.schema.json's maxItems
#define APP_SPEAKER_ID_PREFIX "spk_" // speaker_set.schema.json's id: this prefix,
#define APP_SPEAKER_ID_DIGITS_MIN 3  // then at least this many digits
#define APP_SPEAKER_ID_DIGITS_MAX 5  // and at most this many
#define APP_SPEAKER_ID_BYTES (sizeof(APP_SPEAKER_ID_PREFIX) + APP_SPEAKER_ID_DIGITS_MAX) // terminator in
#define APP_SPEAKER_NAME_MAX_CHARS 31 // speaker_set.schema.json's name maxLength
#define APP_SPEAKER_NAME_BYTES (APP_SPEAKER_NAME_MAX_CHARS * 4 + 1) // UTF-8, terminator in

typedef enum {
    APP_BIT_WIFI_OK = 1u << 0,
    APP_BIT_MQTT_OK = 1u << 1,
    APP_BIT_TIME_OK = 1u << 2,
    APP_BIT_MODELS_OK = 1u << 3,
    APP_BIT_STREAM_ON = 1u << 4,
    APP_BIT_SPEAKING = 1u << 5,
    APP_BIT_CALIBRATING = 1u << 6,
    APP_BIT_OTA_RUNNING = 1u << 7,
    APP_BIT_NOTE_ON = 1u << 8,   // nhan_task copies hops into sb_note
    APP_BIT_NOTE_STOP = 1u << 9, // the board's page pressed Dừng: the sample ends
} app_system_bit_t;

typedef enum {
    APP_STATE_LISTEN = 0, // NGHE in KEHOACH 5.4
    APP_STATE_COMMAND,    // LENH
    APP_STATE_REPLY,      // DAP
} app_state_t;

typedef enum {
    APP_EVT_WAKE = 0,
    APP_EVT_COMMAND,
    APP_EVT_REJECT,
    APP_EVT_ERROR,
    APP_EVT_CAPTURE,
    APP_EVT_CONFIG, // code: the NVS key a setting is kept under
} app_event_kind_t;

typedef enum {
    APP_VISION_PHOTO = 0, // photograph, run detect on it, keep and send
    APP_VISION_PREVIEW,   // frames to the host until these requests stop
    APP_VISION_JOURNAL,   // a voice note, then both pictures
    APP_VISION_SAMPLE,    // a sample for the web: a note without a picture
    APP_VISION_STEP,      // a picture of a guided entry, judged by its rule
    APP_VISION_SAY,       // a note of a guided entry, without a picture
    APP_VISION_CLOSE,     // a record that only ends a guided entry
    APP_VISION_WARM,      // an entry asks for a picture: settle and wait
    APP_VISION_COOL,      // it left off asking: the sensor rests
} app_vision_mode_t;

typedef enum {
    APP_ENTRY_OPEN = 0,
    APP_ENTRY_DONE,
    APP_ENTRY_STOPPED,
    APP_ENTRY_TIMEOUT,
} app_entry_end_t;

// Where a capture stands in a guided journal entry, and what its picture must show (KEHOACH 3.22).
typedef struct {
    char activity_id[APP_EVT_ID_MAX_BYTES];
    uint32_t version;                       // of the activity_set the entry runs
    uint32_t started_ms;                    // uptime the entry began at: with boot, its name
    uint8_t step;                           // the action, from 0; how many there are in a CLOSE
    uint8_t attempt;                        // pictures asked of that action, this one included
    uint8_t checks;                         // the quality reasons that count, as bits
    uint8_t n_classes;                      // 0: a picture of anything
    uint8_t classes[APP_ENTRY_CLASSES_MAX]; // detect's, any one will do
    bool last;                              // the entry is done once this action is
    app_entry_end_t end;                    // what a CLOSE says
} app_entry_t;

typedef enum {
    APP_NOTE_VAD = 1u << 0,  // the front end heard speech in this hop
    APP_NOTE_DEAF = 1u << 1, // the speaker played: neither speech nor quiet
} app_note_flag_t;

typedef struct {
    uint32_t seq;
    uint8_t flags; // app_note_flag_t
    int16_t pcm[GEN_GRID_HOP_SAMPLES];
} app_note_hop_t;

typedef struct {
    app_vision_mode_t mode;
    uint8_t seconds;                     // a SAMPLE's longest
    char sample_id[APP_SAMPLE_ID_BYTES]; // a SAMPLE's takeId of the board's work
    app_entry_t entry;                   // of STEP, SAY and CLOSE
} app_vision_req_t;

typedef enum {
    APP_JOURNAL_JUDGED = 0, // the picture is taken, reasons says how it did
    APP_JOURNAL_FAILED,     // the camera gave none, or no card for a note
    APP_JOURNAL_NOTED,      // the note ended, kept says whether a record has it
} app_journal_kind_t;

typedef struct {
    app_journal_kind_t kind;
    uint32_t started_ms; // the entry it answers
    uint8_t reasons;     // quality.schema.json's, as bits; 0 when it will do
    bool kept;
} app_journal_evt_t;

// The voice clips a board's sets name, each once: a block of PSRAM its receiver frees (KEHOACH 3.22).
typedef struct {
    uint16_t list; // this list's number, counted up from 1
    uint16_t count;
    uint32_t ids[]; // a clip's eight hex digits as a number; 0 is no clip
} app_clips_t;

typedef struct {
    uint32_t seq;      // the entry's
    uint16_t max_hops; // the longest it records
    bool sample;       // ends at Dừng or max_hops, never on speech
    bool guided;       // no beep after it, nothing kept without speech
} app_note_req_t;

typedef struct {
    char take_id[APP_SAMPLE_ID_BYTES];
    bool saved; // the card holds the WAV and its record
    bool sent;  // the WAV and the record reached the outbox
} app_sample_done_t;

typedef enum {
    APP_WIFI_SCAN = 0,
    APP_WIFI_JOIN, // saved only once it joins (KEHOACH 7.2)
    APP_WIFI_FORGET,
} app_wifi_op_t;

typedef struct {
    app_wifi_op_t op;
    bool from_afar; // down/cmd: kept once the broker answers (KEHOACH 7.2)
    char ssid[APP_WIFI_SSID_BYTES + 1];
    char password[APP_WIFI_PASSWORD_BYTES + 1];
} app_wifi_req_t;

typedef enum {
    APP_BT_SEARCH = 0,
    APP_BT_PAIR,
    APP_BT_UNLINK, // let go, still paired
    APP_BT_FORGET,
} app_bt_op_t;

typedef struct {
    app_bt_op_t op;
    uint8_t address[6]; // all but SEARCH; most significant byte first
} app_bt_req_t;

typedef struct {
    app_event_kind_t kind;
    uint32_t seq; // frame seq the decision rests on
    uint16_t score_permille;
    uint16_t margin_permille;
    int16_t doa_deg;          // -1 when unknown
    int16_t speaker_permille; // the speaker check's score, valid with has_speaker
    bool has_speaker;
    uint8_t enrol_count; // commands enrolled so far; 0 outside an enrolment
    char command_id[APP_EVT_ID_MAX_BYTES];
    char code[APP_EVT_CODE_MAX_BYTES];     // upper-case code, e.g. LOW_MARGIN
    char speaker_id[APP_SPEAKER_ID_BYTES]; // best match or the one enrolling; "" when none
    uint32_t boot;                         // CAPTURE: the boot and seq name the picture
    uint32_t capture_seq;
    uint32_t image_bytes;
    bool saved;    // CAPTURE: the picture reached the SD card
    uint32_t clip; // COMMAND: the voice clip that answers it, 0 for a tone
} app_event_t;

typedef enum {
    APP_TONE_NONE = 0, // speak the response or the text instead
    APP_TONE_WAKE,     // heard the wake word
    APP_TONE_COMMAND,  // took a command
    APP_TONE_DONE,     // a picture is finished
    APP_TONE_FAIL,     // nothing understood, or a picture failed
    APP_TONE_TEST,     // noise for measuring aec, from the console
    APP_TONE_RETAKE,   // a picture falls short: take another
} app_tone_t;

typedef struct {
    app_tone_t tone;                        // alone, or in place of a clip the card lacks
    char response_id[APP_EVT_ID_MAX_BYTES]; // empty when text is set
    char text[APP_SPEAK_TEXT_MAX_BYTES];    // UTF-8, from SPEAK
    char clip[APP_SPEAK_CLIP_BYTES];        // a WAV on the card, played first
} app_speak_req_t;

typedef struct {
    char id[APP_SPEAKER_ID_BYTES];
    char name[APP_SPEAKER_NAME_BYTES];
} app_speaker_t;

typedef struct {
    uint32_t version; // newest wins: one not above the held version is ignored
    bool check;
    uint8_t count;
    app_speaker_t speakers[APP_SPEAKERS_MAX];
} app_speaker_set_t;

typedef enum {
    APP_SPEAKER_SET = 0, // the whole roster
    APP_SPEAKER_ENROL,   // the next commands become id's voiceprint
    APP_SPEAKER_ENROL_CANCEL,
} app_speaker_op_t;

typedef struct {
    app_speaker_op_t op;
    char id[APP_SPEAKER_ID_BYTES]; // ENROL
    app_speaker_set_t set;         // SET
} app_speaker_request_t;

typedef struct {
    uint32_t serial; // rises with each change
    uint32_t version;
    bool check;
    uint8_t count;
    app_speaker_t speakers[APP_SPEAKERS_MAX]; // in slot order
    bool enrolled[APP_SPEAKERS_MAX];          // a voiceprint of the loaded speaker entry
    char enrolling[APP_SPEAKER_ID_BYTES];     // "" without an enrolment
    uint8_t enrol_count;                      // its commands so far
    char ended[APP_SPEAKER_ID_BYTES];         // the last enrolment over, "" until one ends
    bool ended_whole;                         // it ended with a voiceprint
} app_speaker_state_t;

#ifdef __cplusplus
}
#endif
