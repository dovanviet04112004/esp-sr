/** Error codes the project adds to esp_err_t, and the codes events carry upward (contracts/schema/event).
 *  @ctx any | non-blocking
 */
#pragma once

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define APP_ERR_BASE 0x70000
#define APP_ERR_GRID_MISMATCH (APP_ERR_BASE + 1)       // model trained on another grid
#define APP_ERR_CALIB_MISSING (APP_ERR_BASE + 2)       // NVS calib/* absent
#define APP_ERR_FRAME_GAP (APP_ERR_BASE + 3)           // seq jumped between two hops
#define APP_ERR_COMMANDS_INVALID (APP_ERR_BASE + 4)    // not a command set, or lang_vi cannot read a line
#define APP_ERR_SPEAKERS_INVALID (APP_ERR_BASE + 5)    // not a roster: an id twice or malformed, a bad name
#define APP_ERR_SPEAKER_UNKNOWN (APP_ERR_BASE + 6)     // the id is not on the roster
#define APP_ERR_SPEAKERS_NOT_SAVED (APP_ERR_BASE + 7)  // the roster is in use, NVS not written
#define APP_ERR_RECORD_INVALID (APP_ERR_BASE + 8)      // a card's .JSN is not a record
#define APP_ERR_OTA_INVALID (APP_ERR_BASE + 9)         // not an ota_manifest
#define APP_ERR_ACTIVITIES_INVALID (APP_ERR_BASE + 10) // not an activity set, or lang_vi cannot read one

#define APP_CODE_LOW_SCORE "LOW_SCORE"
#define APP_CODE_LOW_MARGIN "LOW_MARGIN"
#define APP_CODE_LOW_SYLLABLE "LOW_SYLLABLE" // the best command's worst syllable fell past delta3
#define APP_CODE_PART "PART"                 // a part of the best command scored at least as well
#define APP_CODE_TIMEOUT "TIMEOUT"
#define APP_CODE_FRAME_GAP "FRAME_GAP"
#define APP_CODE_GRID_MISMATCH "GRID_MISMATCH"
#define APP_CODE_COMMANDS_INVALID "COMMANDS_INVALID"     // with commandId: the line lang_vi cannot read
#define APP_CODE_COMMANDS_REFUSED "COMMANDS_REFUSED"     // this image cannot take a new set
#define APP_CODE_COMMANDS_NOT_SAVED "COMMANDS_NOT_SAVED" // in use until reboot, set.json old
#define APP_CODE_SPEAKER "SPEAKER"                       // the speaker scored under the threshold
#define APP_CODE_SPEAKER_BUSY "SPEAKER_BUSY"             // no verify slot free, or the audio left the ring
#define APP_CODE_SPEAKER_UNENROLLED "SPEAKER_UNENROLLED" // checking on, no voiceprint of this model
#define APP_CODE_SPEAKER_ENROLLING "SPEAKER_ENROLLING"   // the command enrolled, not executed
#define APP_CODE_SPEAKERS_INVALID "SPEAKERS_INVALID"     // the roster sent is not one, the held one stays
#define APP_CODE_SPEAKERS_REFUSED "SPEAKERS_REFUSED"     // no speaker in the image, or q_spk full
#define APP_CODE_SPEAKERS_NOT_SAVED "SPEAKERS_NOT_SAVED" // in use until reboot, NVS old
#define APP_CODE_SPEAKER_UNKNOWN "SPEAKER_UNKNOWN"       // ENROL of an id not on the roster
#define APP_CODE_VISION_BUSY "VISION_BUSY"               // a capture is running, this one is refused
#define APP_CODE_CAMERA_FAIL "CAMERA_FAIL"               // no camera, or it gave no frame
#define APP_CODE_DETECT_FAIL "DETECT_FAIL"               // the picture left, detect did not run
#define APP_CODE_SAMPLE_FAIL "SAMPLE_FAIL"               // no card, or the card refused the sample
#define APP_CODE_CONFIG_REFUSED "CONFIG_REFUSED"         // SET_CONFIG of a key or value not taken
#define APP_CODE_CONFIG_NOT_SAVED "CONFIG_NOT_SAVED"     // in use until reboot, NVS old
#define APP_CODE_ACTIVITIES_INVALID "ACTIVITIES_INVALID" // with commandId: the work lang_vi cannot read
#define APP_CODE_ACTIVITIES_REFUSED "ACTIVITIES_REFUSED" // this image cannot take new works
#define APP_CODE_ACTIVITIES_NOT_SAVED "ACTIVITIES_NOT_SAVED" // in use until reboot, act.json old
#define APP_CODE_ACTIVITY_UNKNOWN "ACTIVITY_UNKNOWN"         // START_ACTIVITY of a work not held

#ifdef __cplusplus
}
#endif
