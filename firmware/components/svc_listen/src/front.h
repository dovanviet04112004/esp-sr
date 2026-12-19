#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "dsp_spec/swift_front.h"
#include "esp_err.h"

// Where SwiftF0's front end runs, nhan_task or core 1's cao_task (KEHOACH 5.1, ADR-0058). Each hop is one
// front_give then one front_take on nhan_task; the frame taken is that of the hop front_lag_hops() back.
esp_err_t front_init(dsp_spec_swift_front_t *front);
void front_give(const int16_t *pcm);
esp_err_t front_take(float *out, bool *ready);
void front_reset(void);
uint32_t front_lag_hops(void);
