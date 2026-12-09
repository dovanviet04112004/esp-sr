// The walked track of KEHOACH 3.20: do_task picks its points and stops into sb_trk, vet_task writes TRK
// files.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "freertos/FreeRTOS.h"
#include "freertos/message_buffer.h"
#include "gen_sensing.h"

void track_init(MessageBufferHandle_t card, uint32_t boot);

void track_place(int64_t now_us, const gen_sensing_track_point_t *point);

void track_stop(int64_t now_us, const gen_sensing_track_stop_t *stop);

bool track_owns(uint8_t type);

void track_store(const uint8_t *message, size_t bytes);

void track_flush(void);
