// The raw log of KEHOACH 3.20: do_task feeds records into sb_trk, vet_task writes them to the card.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "freertos/FreeRTOS.h"
#include "freertos/message_buffer.h"

void navlog_init(MessageBufferHandle_t card, uint32_t boot, uint16_t accel_lsb_per_g,
                 uint16_t gyro_lsb_per_dps_e1);

void navlog_request(uint32_t seconds);

void navlog_shutter(uint32_t boot, uint32_t capture_seq, int64_t at_us);

void navlog_tick(int64_t now_us);

void navlog_record(const uint8_t *record, size_t bytes);

void navlog_event(int64_t at_us, uint16_t code, uint32_t a);

void navlog_store(const uint8_t *message, size_t bytes);

void navlog_flush(void);
