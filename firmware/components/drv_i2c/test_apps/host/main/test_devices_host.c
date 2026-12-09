#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "drv_i2c.h"
#include "drv_i2c/ads1115.h"
#include "drv_i2c/mpu6500.h"

#define MPU_ADDRESS 0x68
#define ADC_ADDRESS 0x48
#define REGISTERS 256
#define ADC_CONFIG 1

#define REG_INT_STATUS 0x3A
#define REG_FIFO_COUNT 0x72
#define REG_FIFO_R_W 0x74
#define REG_USER_CTRL 0x6A
#define FIFO_RESET 0x04
#define FIFO_BYTES_MAX 4096

static uint8_t s_mpu[REGISTERS];
static uint8_t s_fifo[FIFO_BYTES_MAX];
static size_t s_fifo_bytes;
static uint16_t s_adc[4];
static int s_mpu_writes;
static uint16_t s_last_config;
static esp_err_t s_bus_error;

// The chip's FIFO as a byte queue: FIFO_R_W pops, FIFO_COUNT tells its length, INT_STATUS clears when read.
static void read_mpu(uint8_t first, uint8_t *out, size_t out_bytes)
{
    if (first == REG_FIFO_R_W) {
        assert(out_bytes <= s_fifo_bytes);
        memcpy(out, s_fifo, out_bytes);
        memmove(s_fifo, s_fifo + out_bytes, s_fifo_bytes - out_bytes);
        s_fifo_bytes -= out_bytes;
    } else if (first == REG_FIFO_COUNT) {
        assert(out_bytes == 2);
        out[0] = (uint8_t)(s_fifo_bytes >> 8);
        out[1] = (uint8_t)s_fifo_bytes;
    } else {
        memcpy(out, &s_mpu[first], out_bytes);
        if (first == REG_INT_STATUS) { s_mpu[REG_INT_STATUS] = 0; }
    }
}

esp_err_t drv_i2c_read(uint8_t address, const uint8_t *command, size_t command_bytes, uint8_t *out,
                       size_t out_bytes)
{
    assert(command_bytes == 1);
    if (s_bus_error != ESP_OK) { return s_bus_error; }
    if (address == MPU_ADDRESS) {
        read_mpu(command[0], out, out_bytes);
    } else {
        assert(address == ADC_ADDRESS && out_bytes == 2);
        out[0] = (uint8_t)(s_adc[command[0]] >> 8);
        out[1] = (uint8_t)s_adc[command[0]];
    }
    return ESP_OK;
}

esp_err_t drv_i2c_write(uint8_t address, const uint8_t *bytes, size_t n_bytes)
{
    if (s_bus_error != ESP_OK) { return s_bus_error; }
    if (address == MPU_ADDRESS) {
        assert(n_bytes == 2);
        s_mpu[bytes[0]] = bytes[1];
        s_mpu_writes++;
        if (bytes[0] == REG_USER_CTRL && (bytes[1] & FIFO_RESET) != 0) { s_fifo_bytes = 0; }
    } else {
        assert(n_bytes == 3 && bytes[0] == ADC_CONFIG);
        s_last_config = (uint16_t)((uint16_t)bytes[1] << 8 | bytes[2]);
    }
    return ESP_OK;
}

static void set_big_endian(uint8_t *at, int16_t value)
{
    at[0] = (uint8_t)((uint16_t)value >> 8);
    at[1] = (uint8_t)value;
}

static void push_sample(const int16_t accel[3], const int16_t gyro[3])
{
    for (int axis = 0; axis < 3; axis++) {
        set_big_endian(&s_fifo[s_fifo_bytes + 2 * axis], accel[axis]);
        set_big_endian(&s_fifo[s_fifo_bytes + 6 + 2 * axis], gyro[axis]);
    }
    s_fifo_bytes += DRV_I2C_MPU6500_SAMPLE_BYTES;
}

static void test_an_mpu6500_is_set_up_for_its_fifo_at_100_hz(void)
{
    memset(s_mpu, 0, sizeof(s_mpu));
    s_mpu[0x75] = 0x70;
    s_mpu_writes = 0;
    s_fifo_bytes = 7;
    assert(drv_i2c_mpu6500_init() == ESP_OK);
    assert(s_mpu_writes == 9 && s_mpu[0x6B] == 0x01 && s_mpu[0x19] == 9);
    assert(s_mpu[0x1A] == 0x43 && s_mpu[0x1D] == 0x03 && s_mpu[0x1B] == 0x10 && s_mpu[0x1C] == 0x10);
    assert(s_mpu[0x38] == 0x10 && s_mpu[0x23] == 0x78 && s_mpu[0x6A] == 0x44);
    assert(s_fifo_bytes == 0);
    assert(drv_i2c_mpu6500_accel_lsb_per_g() == 4096 && drv_i2c_mpu6500_gyro_lsb_per_dps_e1() == 328);
}

static void test_the_fifo_gives_whole_samples_oldest_first(void)
{
    const int16_t accel[2][3] = {{-516, -4056, 4096}, {1, 2, 3}};
    const int16_t gyro[2][3] = {{33, -66, 0}, {-1, -2, -3}};
    push_sample(accel[0], gyro[0]);
    push_sample(accel[1], gyro[1]);
    push_sample(accel[1], gyro[0]);
    s_fifo_bytes += 5; // half a sample still being written
    drv_i2c_mpu6500_raw_t samples[4];
    size_t got = 0;
    bool overflowed = true;
    assert(drv_i2c_mpu6500_drain(samples, 2, &got, &overflowed) == ESP_OK);
    assert(got == 2 && !overflowed);
    assert(samples[0].accel[0] == -516 && samples[0].accel[1] == -4056 && samples[0].accel[2] == 4096);
    assert(samples[0].gyro[0] == 33 && samples[0].gyro[1] == -66 && samples[0].gyro[2] == 0);
    assert(samples[1].accel[2] == 3 && samples[1].gyro[2] == -3);
    assert(drv_i2c_mpu6500_drain(samples, 4, &got, &overflowed) == ESP_OK);
    assert(got == 1 && samples[0].accel[0] == 1 && samples[0].gyro[1] == -66);
    assert(s_fifo_bytes == 5);
    // Negative control: a partial sample alone gives nothing and stays queued.
    assert(drv_i2c_mpu6500_drain(samples, 4, &got, &overflowed) == ESP_OK);
    assert(got == 0 && !overflowed && s_fifo_bytes == 5);
}

static void test_an_overflow_restarts_the_fifo_and_says_so(void)
{
    drv_i2c_mpu6500_raw_t samples[4];
    size_t got = 1;
    bool overflowed = false;
    s_mpu[REG_INT_STATUS] = 0x10;
    s_fifo_bytes = 36;
    assert(drv_i2c_mpu6500_drain(samples, 4, &got, &overflowed) == ESP_OK);
    assert(got == 0 && overflowed && s_fifo_bytes == 0 && s_mpu[REG_INT_STATUS] == 0);
    s_fifo_bytes = 512;
    assert(drv_i2c_mpu6500_drain(samples, 4, &got, &overflowed) == ESP_OK);
    assert(got == 0 && overflowed && s_fifo_bytes == 0);
    s_fifo_bytes = 12;
    assert(drv_i2c_mpu6500_drain(samples, 4, &got, &overflowed) == ESP_OK);
    assert(got == 1 && !overflowed);
}

static void test_the_temperature_reads_in_tenths(void)
{
    set_big_endian(&s_mpu[0x41], 3584); // 31.7 degrees
    int16_t temp_c_e1 = 0;
    assert(drv_i2c_mpu6500_temp(&temp_c_e1) == ESP_OK);
    assert(temp_c_e1 == 317);
}

static void test_negative_control_another_chip_at_0x68_is_refused_untouched(void)
{
    memset(s_mpu, 0, sizeof(s_mpu));
    s_mpu[0x75] = 0x68;
    s_mpu_writes = 0;
    assert(drv_i2c_mpu6500_init() == ESP_ERR_NOT_FOUND);
    assert(s_mpu_writes == 0);
}

static void test_the_adc_walks_its_inputs_a_step_at_a_time(void)
{
    s_adc[2] = 0x8000;
    s_adc[3] = 0x7FFF;
    drv_i2c_ads1115_t adc;
    assert(drv_i2c_ads1115_init(&adc) == ESP_OK);
    assert(s_last_config == 0xC383);
    const uint16_t raw[4] = {8000, 16, 0xFFF8, 26400}; // 1 V, 2 mV, -1 mV, 3.3 V
    for (int channel = 0; channel < 4; channel++) {
        s_adc[0] = raw[channel];
        assert(drv_i2c_ads1115_step(&adc) == ESP_OK);
    }
    assert(adc.channel_mv[0] == 1000 && adc.channel_mv[1] == 2 && adc.channel_mv[2] == -1 &&
           adc.channel_mv[3] == 3300);
    assert(adc.converting == 0 && s_last_config == 0xC383);
    s_adc[0] = 8000;
    assert(drv_i2c_ads1115_step(&adc) == ESP_OK);
    assert(s_last_config == 0xD383);
}

static void test_negative_control_thresholds_off_their_reset_values_are_refused(void)
{
    s_adc[2] = 0x0000;
    s_adc[3] = 0x7FFF;
    drv_i2c_ads1115_t adc;
    s_last_config = 0;
    assert(drv_i2c_ads1115_init(&adc) == ESP_ERR_NOT_FOUND);
    assert(s_last_config == 0);
}

static void test_a_bus_error_reaches_the_caller(void)
{
    s_bus_error = ESP_FAIL;
    drv_i2c_mpu6500_raw_t samples[2];
    size_t got = 1;
    bool overflowed = true;
    drv_i2c_ads1115_t adc = {0};
    assert(drv_i2c_mpu6500_drain(samples, 2, &got, &overflowed) == ESP_FAIL);
    assert(got == 0 && !overflowed);
    assert(drv_i2c_ads1115_step(&adc) == ESP_FAIL);
    assert(adc.converting == 0);
    s_bus_error = ESP_OK;
}

int main(void)
{
    test_an_mpu6500_is_set_up_for_its_fifo_at_100_hz();
    test_the_fifo_gives_whole_samples_oldest_first();
    test_an_overflow_restarts_the_fifo_and_says_so();
    test_the_temperature_reads_in_tenths();
    test_negative_control_another_chip_at_0x68_is_refused_untouched();
    test_the_adc_walks_its_inputs_a_step_at_a_time();
    test_negative_control_thresholds_off_their_reset_values_are_refused();
    test_a_bus_error_reaches_the_caller();
    puts("i2c devices: all passed");
    return 0;
}
