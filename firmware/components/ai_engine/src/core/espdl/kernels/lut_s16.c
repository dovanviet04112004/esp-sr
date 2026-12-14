#include "espdl_chip_kernels.h"
#include "espdl_kernels.hpp"

void ai_engine_lut_s16(int16_t *values, int n, const int16_t *middle, int shift)
{
    for (int i = 0; i < n; i++) {
        values[i] = middle[chip_table_index(values[i], shift)];
    }
}
