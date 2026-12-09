#include "drv_i2c/mpu6500.h"

#include <stddef.h>

#include "drv_i2c.h"
#include "gen_sensing.h"

#define ADDRESS 0x68
#define REG_SMPLRT_DIV 0x19
#define REG_CONFIG 0x1A
#define REG_GYRO_CONFIG 0x1B
#define REG_ACCEL_CONFIG 0x1C
#define REG_ACCEL_CONFIG2 0x1D
#define REG_FIFO_EN 0x23
#define REG_INT_ENABLE 0x38
#define REG_INT_STATUS 0x3A
#define REG_TEMP_OUT 0x41
#define REG_USER_CTRL 0x6A
#define REG_PWR_MGMT_1 0x6B
#define REG_FIFO_COUNT 0x72
#define REG_FIFO_R_W 0x74
#define REG_WHO_AM_I 0x75
#define WHO_AM_I_MPU6500 0x70
#define CLOCK_BEST 0x01 // the gyro's PLL once it runs (datasheet)
#define CONFIG_FIFO_STOP_WHEN_FULL 0x40
#define FIFO_EN_ACCEL_GYRO 0x78 // the FIFO then holds accel x y z, gyro x y z (datasheet)
#define INT_FIFO_OVERFLOW 0x10
#define USER_CTRL_FIFO_ON 0x40
#define USER_CTRL_FIFO_RESET 0x04
#define FIFO_COUNT_HIGH_BITS 0x1F
#define RANGE_SHIFT 3
#define INTERNAL_RATE_HZ 1000 // with the DLPF on (datasheet)
#define FULL_SCALE_COUNTS 32768
#define E1 10
#define TEMP_LSB_PER_C_E2 33387 // 333.87 LSB a degree, 21 degrees at zero (datasheet)
#define TEMP_ZERO_C_E1 210
#define E2_OVER_E1 100

#if GEN_SENSING_NAV_IMU_LOWPASS_HZ == 41
#define LOW_PASS 3 // gyro 41 Hz, accel 44.8 Hz (datasheet)
#elif GEN_SENSING_NAV_IMU_LOWPASS_HZ == 20
#define LOW_PASS 4
#elif GEN_SENSING_NAV_IMU_LOWPASS_HZ == 92
#define LOW_PASS 2
#else
#error "nav.imu.lowpass_hz must be 20, 41 or 92"
#endif

#if GEN_SENSING_NAV_IMU_ACCEL_RANGE_G == 2
#define ACCEL_RANGE 0
#elif GEN_SENSING_NAV_IMU_ACCEL_RANGE_G == 4
#define ACCEL_RANGE 1
#elif GEN_SENSING_NAV_IMU_ACCEL_RANGE_G == 8
#define ACCEL_RANGE 2
#elif GEN_SENSING_NAV_IMU_ACCEL_RANGE_G == 16
#define ACCEL_RANGE 3
#else
#error "nav.imu.accel_range_g must be 2, 4, 8 or 16"
#endif

#if GEN_SENSING_NAV_IMU_GYRO_RANGE_DPS == 250
#define GYRO_RANGE 0
#elif GEN_SENSING_NAV_IMU_GYRO_RANGE_DPS == 500
#define GYRO_RANGE 1
#elif GEN_SENSING_NAV_IMU_GYRO_RANGE_DPS == 1000
#define GYRO_RANGE 2
#elif GEN_SENSING_NAV_IMU_GYRO_RANGE_DPS == 2000
#define GYRO_RANGE 3
#else
#error "nav.imu.gyro_range_dps must be 250, 500, 1000 or 2000"
#endif

_Static_assert(INTERNAL_RATE_HZ % GEN_SENSING_NAV_IMU_RATE_HZ == 0, "nav.imu.rate_hz must divide 1 kHz");
_Static_assert(DRV_I2C_MPU6500_SAMPLE_BYTES == sizeof(drv_i2c_mpu6500_raw_t),
               "a FIFO sample is the raw struct");

static esp_err_t set_register(uint8_t reg, uint8_t value)
{
    const uint8_t bytes[] = {reg, value};
    return drv_i2c_write(ADDRESS, bytes, sizeof(bytes));
}

static esp_err_t read_registers(uint8_t first, uint8_t *out, size_t bytes)
{
    return drv_i2c_read(ADDRESS, &first, 1, out, bytes);
}

static int16_t big_endian(const uint8_t *bytes)
{
    return (int16_t)((uint16_t)bytes[0] << 8 | bytes[1]);
}

static esp_err_t restart_fifo(void)
{
    return set_register(REG_USER_CTRL, USER_CTRL_FIFO_ON | USER_CTRL_FIFO_RESET);
}

esp_err_t drv_i2c_mpu6500_init(void)
{
    uint8_t id = 0;
    esp_err_t err = read_registers(REG_WHO_AM_I, &id, 1);
    if (err != ESP_OK) { return err; }
    if (id != WHO_AM_I_MPU6500) { return ESP_ERR_NOT_FOUND; }
    const uint8_t setup[][2] = {
        {REG_PWR_MGMT_1, CLOCK_BEST},
        {REG_SMPLRT_DIV, INTERNAL_RATE_HZ / GEN_SENSING_NAV_IMU_RATE_HZ - 1},
        {REG_CONFIG, CONFIG_FIFO_STOP_WHEN_FULL | LOW_PASS},
        {REG_GYRO_CONFIG, GYRO_RANGE << RANGE_SHIFT},
        {REG_ACCEL_CONFIG, ACCEL_RANGE << RANGE_SHIFT},
        {REG_ACCEL_CONFIG2, LOW_PASS},
        {REG_INT_ENABLE, INT_FIFO_OVERFLOW},
        {REG_FIFO_EN, FIFO_EN_ACCEL_GYRO},
    };
    for (size_t i = 0; err == ESP_OK && i < sizeof(setup) / sizeof(setup[0]); i++) {
        err = set_register(setup[i][0], setup[i][1]);
    }
    return err == ESP_OK ? restart_fifo() : err;
}

esp_err_t drv_i2c_mpu6500_drain(drv_i2c_mpu6500_raw_t *samples, size_t max, size_t *got, bool *overflowed)
{
    *got = 0;
    *overflowed = false;
    uint8_t status = 0;
    uint8_t count[2] = {0};
    // Reading INT_STATUS clears it, so one read tells of every overflow since the last drain.
    esp_err_t err = read_registers(REG_INT_STATUS, &status, 1);
    if (err == ESP_OK) { err = read_registers(REG_FIFO_COUNT, count, sizeof(count)); }
    if (err != ESP_OK) { return err; }
    const size_t queued = ((size_t)(count[0] & FIFO_COUNT_HIGH_BITS) << 8) | count[1];
    if ((status & INT_FIFO_OVERFLOW) != 0 || queued >= GEN_SENSING_NAV_IMU_FIFO_BYTES) {
        *overflowed = true;
        return restart_fifo();
    }
    size_t whole = queued / DRV_I2C_MPU6500_SAMPLE_BYTES;
    if (whole > max) { whole = max; }
    if (whole > GEN_SENSING_NAV_IMU_BATCH_MAX) { whole = GEN_SENSING_NAV_IMU_BATCH_MAX; }
    if (whole == 0) { return ESP_OK; }
    uint8_t raw[GEN_SENSING_NAV_IMU_BATCH_MAX * DRV_I2C_MPU6500_SAMPLE_BYTES];
    err = read_registers(REG_FIFO_R_W, raw, whole * DRV_I2C_MPU6500_SAMPLE_BYTES);
    if (err != ESP_OK) { return err; }
    for (size_t i = 0; i < whole; i++) {
        const uint8_t *at = &raw[i * DRV_I2C_MPU6500_SAMPLE_BYTES];
        for (size_t axis = 0; axis < DRV_I2C_MPU6500_AXES; axis++) {
            samples[i].accel[axis] = big_endian(&at[2 * axis]);
            samples[i].gyro[axis] = big_endian(&at[2 * (DRV_I2C_MPU6500_AXES + axis)]);
        }
    }
    *got = whole;
    return ESP_OK;
}

esp_err_t drv_i2c_mpu6500_temp(int16_t *temp_c_e1)
{
    uint8_t raw[2];
    const esp_err_t err = read_registers(REG_TEMP_OUT, raw, sizeof(raw));
    if (err != ESP_OK) { return err; }
    const int32_t temp = big_endian(raw);
    *temp_c_e1 = (int16_t)(temp * E1 * E2_OVER_E1 / TEMP_LSB_PER_C_E2 + TEMP_ZERO_C_E1);
    return ESP_OK;
}

uint16_t drv_i2c_mpu6500_accel_lsb_per_g(void)
{
    return FULL_SCALE_COUNTS / GEN_SENSING_NAV_IMU_ACCEL_RANGE_G;
}

uint16_t drv_i2c_mpu6500_gyro_lsb_per_dps_e1(void)
{
    return (uint16_t)(((int32_t)FULL_SCALE_COUNTS * E1 + GEN_SENSING_NAV_IMU_GYRO_RANGE_DPS / 2) /
                      GEN_SENSING_NAV_IMU_GYRO_RANGE_DPS);
}
