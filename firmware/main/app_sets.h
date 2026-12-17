/** What the board listens for (KEHOACH 3.22): the works of act.json while it holds any, else the commands of
 * set.json, and an entry's few words while one runs. A new set comes in between two utterances.
 *  @ctx nhan_task alone after app_boot, but for the calls that say otherwise
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "app_wiring.h"
#include "esp_err.h"
#include "gen_payload.h"
#include "sdkconfig.h"
#include "svc_listen.h"
#if CONFIG_APP_JOURNAL_ENABLE
#include "svc_journal.h"
#endif

#ifdef __cplusplus
extern "C" {
#endif

/** Read both sets from flash and start the listener on the one that counts.
 *  @ctx app_boot | blocking, allocates in PSRAM | once, after ai_engine_load | cfg's commands are filled here
 *  @ret ESP_OK | ESP_ERR_NO_MEM | sys_storage_read_file's, net_mqtt_parse_command_set's, svc_listen_init's
 */
esp_err_t app_sets_load(svc_listen_config_t *cfg);

/** Hand the works to svc_journal and the list of clips to svc_voice, both up by now.
 *  @ctx app_boot | non-blocking | once, after app_sets_load
 */
void app_sets_share(void);

/** While no utterance is under way, take what waits: the words an entry asks for, then a new set once every
 * clip it names is on the card; the one in use goes on until then.
 *  @ctx nhan_task | blocking as a set takes over: lang_vi, the engine's tree, one flash write | once a loop
 *  @param seq the newest hop, for the ERROR of a set that is refused
 */
void app_sets_step(uint32_t seq);

/** Whether a decision comes from an entry's words though no entry wants them any more.
 *  @ctx nhan_task | non-blocking
 */
bool app_sets_stale(void);

/** Whether an entry's camera or note is at work, and no hop goes to the listener (KEHOACH 3.22).
 *  @ctx any | non-blocking, one atomic load
 */
bool app_sets_resting(void);

/** The clip that answers a command in words, 0 without one.
 *  @ctx nhan_task | non-blocking
 */
uint32_t app_sets_reply(const char *command_id);

/** The versions held and the clips on the card, into a heartbeat.
 *  @ctx any | non-blocking
 */
void app_sets_fill(heartbeat_t *hb);

/** Whether a set came in since the last call: the server waits to hear of it.
 *  @ctx gui_task | non-blocking
 */
bool app_sets_changed(void);

#if CONFIG_APP_JOURNAL_ENABLE
/** Ask for the words an entry needs; nhan_task swaps them in at its next idle moment.
 *  @ctx any | non-blocking, one atomic store
 */
void app_sets_focus(svc_journal_focus_t focus);
#endif

#ifdef __cplusplus
}
#endif
