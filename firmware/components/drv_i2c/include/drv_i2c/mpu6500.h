/** The MPU-6500 at 0x68 on board C: acceleration and rotation through its FIFO, and its own temperature
 *  (KEHOACH 3.19, 3.20).
 *  @ctx dong_task after drv_i2c_init | never creates a task
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DRV_I2C_MPU6500_AXES 3
#define DRV_I2C_MPU6500_SAMPLE_BYTES 12 // accel x y z, gyro x y z, int16 each

typedef struct {
    int16_t accel[DRV_I2C_MPU6500_AXES]; // counts, drv_i2c_mpu6500_accel_lsb_per_g to 1 g
    int16_t gyro[DRV_I2C_MPU6500_AXES];  // counts, ..._gyro_lsb_per_dps_e1 to 10 deg/s
} drv_i2c_mpu6500_raw_t;

/** Check the chip is one, then set its clock, ranges, low-pass filters and sample rate from the nav
 *  section of vision.yaml, and start its FIFO empty.
 *  @ctx app_boot | blocks on the bus
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND another chip answers | the bus's error
 */
esp_err_t drv_i2c_mpu6500_init(void);

/** Read up to max whole samples out of the FIFO, oldest first. An overflow empties the FIFO: what it held is
 *  lost and the next samples start a new run.
 *  @ctx dong_task | blocks on the bus, ~1 ms a sample at 100 kHz | caller owns samples, max of them
 *  @param overflowed true when samples got lost since the last call
 *  @ret ESP_OK | the bus's error, with got 0
 */
esp_err_t drv_i2c_mpu6500_drain(drv_i2c_mpu6500_raw_t *samples, size_t max, size_t *got, bool *overflowed);

/** Read the die temperature.
 *  @ctx dong_task | blocks on the bus
 *  @ret ESP_OK | the bus's error
 */
esp_err_t drv_i2c_mpu6500_temp(int16_t *temp_c_e1);

/** The counts of one g at the range init set.
 *  @ctx any | non-blocking
 */
uint16_t drv_i2c_mpu6500_accel_lsb_per_g(void);

/** The counts of ten degrees a second at the range init set.
 *  @ctx any | non-blocking
 */
uint16_t drv_i2c_mpu6500_gyro_lsb_per_dps_e1(void);

#ifdef __cplusplus
}
#endif
