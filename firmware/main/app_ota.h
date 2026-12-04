/** The product's half of the update through the recovery app (KEHOACH 7.6, ADR-0050): a request of q_ota into
 *  NVS and a restart into the recovery app, and the confirmation of a new firmware once it runs sound.
 *  @ctx task | net_task's internal stack: it writes flash | builds with APP_OTA_ENABLE; a stub otherwise
 */
#pragma once

#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"
#include "sdkconfig.h"

#ifdef __cplusplus
extern "C" {
#endif

#if CONFIG_APP_OTA_ENABLE
/** Confirm a new firmware once Wi-Fi, MQTT and the models are up; take a request of q_ota into NVS
 *  and restart into the recovery app.
 *  @ctx task | net_task, each loop | blocking on flash only when it acts; it does not return after a request
 */
void app_ota_step(QueueHandle_t q_ota, EventGroupHandle_t system);
#else
static inline void app_ota_step(QueueHandle_t q_ota, EventGroupHandle_t system)
{
    (void)q_ota;
    (void)system;
}
#endif

#ifdef __cplusplus
}
#endif
