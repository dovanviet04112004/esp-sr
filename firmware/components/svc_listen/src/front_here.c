#include "front.h"
#include "svc_listen.h"

static dsp_spec_swift_front_t *s_front;
static const int16_t *s_hop;

esp_err_t front_init(dsp_spec_swift_front_t *front)
{
    s_front = front;
    return ESP_OK;
}

void front_give(const int16_t *pcm)
{
    s_hop = pcm;
}

esp_err_t front_take(float *out, bool *ready)
{
    return dsp_spec_swift_front_push(s_front, s_hop, out, ready);
}

void front_reset(void)
{
    dsp_spec_swift_front_reset(s_front);
}

uint32_t front_lag_hops(void)
{
    return 0;
}

esp_err_t svc_listen_front_check(uint32_t hops)
{
    (void)hops;
    return ESP_ERR_NOT_SUPPORTED;
}
