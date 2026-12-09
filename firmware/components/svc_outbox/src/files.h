// Closed card files under a kind's pending marks, sent over up/file until acked (KEHOACH 3.20).
#pragma once

#include <stdbool.h>
#include <stdint.h>

void files_ack(uint8_t kind, uint32_t boot, uint32_t file_seq);

bool files_step(bool online, int64_t now_us);
