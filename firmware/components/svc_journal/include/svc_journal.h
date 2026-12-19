/** The kinds of work a board guides, and the journal entry under way (KEHOACH 3.22): flow.h decides, its
 * lines go to q_speak, its pictures and notes to q_vision, and how they went comes back on q_journal.
 *  @ctx dieu_task after init, svc_journal_take any task's | one entry at a time
 */
#pragma once

#include <stdbool.h>

#include "app_events.h"
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "gen_payload.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    SVC_JOURNAL_FOCUS_OFF = 0, // no entry: what the board holds, after a wake
    SVC_JOURNAL_FOCUS_WIDE,    // the entry's words and the works' names
    SVC_JOURNAL_FOCUS_WORDS,   // the entry's words alone
    SVC_JOURNAL_FOCUS_REST,    // nothing: the camera or a note is at work
} svc_journal_focus_t;

typedef struct {
    QueueHandle_t speak;                      // q_speak: app_speak_req_t; NULL without a speaker
    QueueHandle_t vision;                     // q_vision: app_vision_req_t
    QueueHandle_t results;                    // q_journal: app_journal_evt_t
    void (*focus)(svc_journal_focus_t focus); // what to listen for now; non-blocking
} svc_journal_config_t;

/** Keep the configuration and take the entry's state from PSRAM.
 *  @ctx app_boot | non-blocking | once
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_NO_MEM: no entry ever begins
 */
esp_err_t svc_journal_init(const svc_journal_config_t *cfg);

/** Hold these works from now on; an entry under way goes on with the ones it began with.
 *  @ctx task | m_rules for one pointer, up to 100 ms | set is heap_caps memory, svc_journal's after ESP_OK
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no init | ESP_ERR_TIMEOUT the old ones stay, set the caller's
 */
esp_err_t svc_journal_take(activity_set_t *set);

/** Begin an entry of the work under this id; one under way that has taken nothing yet gives way.
 *  @ctx dieu_task | non-blocking
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND no such work | ESP_ERR_INVALID_STATE an entry has captures already
 *       | ESP_ERR_NOT_SUPPORTED a picture asks for objects the vision model knows none of, or no model is
 *         loaded; the updating line is said
 */
esp_err_t svc_journal_begin(const char *activity_id);

/** Take a heard command: a work's name, or a word of the entry under way.
 *  @ctx dieu_task | non-blocking
 *  @ret false when it is neither, and main's to act on
 */
bool svc_journal_hear(const char *command_id);

/** Whether an entry is under way.
 *  @ctx dieu_task | non-blocking
 */
bool svc_journal_running(void);

/** The button or the web asks for the picture the entry waits for.
 *  @ctx dieu_task | non-blocking
 */
void svc_journal_shoot(void);

/** The button, held, ends the entry.
 *  @ctx dieu_task | non-blocking
 */
void svc_journal_stop(void);

/** Take the results in, let time pass, and hand q_vision what waited for the camera.
 *  @ctx dieu_task | non-blocking | once a loop
 */
void svc_journal_step(void);

#ifdef __cplusplus
}
#endif
