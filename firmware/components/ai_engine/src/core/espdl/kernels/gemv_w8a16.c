#include "espdl_chip_kernels.h"
#include "espdl_kernels.hpp"

enum { kLanes = 8, kBiasBlock = 64 };

void ai_engine_gemv_w8a16(int16_t *y, const int16_t *x, const int8_t *w, const int32_t *run)
{
    const int blocks = run[0];
    const int inputs = run[1];
    const int shift = run[2];
    const int8_t *bias = AI_ENGINE_RUN_PTR(const int8_t *, run, 3);
    const int add = run[4];
    for (int b = 0; b < blocks; b++) {
        const int8_t *block = w + b * inputs * kLanes;
        for (int l = 0; l < kLanes; l++) {
            int64_t acc = chip_bias40(bias + b * kBiasBlock, l);
            for (int i = 0; i < inputs; i++) {
                acc += (int32_t)block[i * kLanes + l] * x[i];
            }
            const int16_t v = chip_round16(acc, shift);
            y[b * kLanes + l] = add ? chip_adds16(y[b * kLanes + l], v) : v;
        }
    }
}
