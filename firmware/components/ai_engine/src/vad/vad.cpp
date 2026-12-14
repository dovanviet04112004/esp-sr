#include "ai_engine.h"
#include "core/branch.hpp"

// No net built (AI_ENGINE_VAD_BACKEND none): svc_listen cuts on dsp_afe's GMM flag (KEHOACH 4.5.2).
namespace ai {

void vad_drop() noexcept
{}

esp_err_t vad_load() noexcept
{
    return ESP_OK;
}

bool vad_ready() noexcept
{
    return false;
}

} // namespace ai

const float *ai_engine_vad_window(void)
{
    return nullptr;
}

esp_err_t ai_engine_vad_step(const float *magnitudes, float *prob)
{
    (void)magnitudes;
    (void)prob;
    return ESP_ERR_INVALID_STATE;
}

void ai_engine_vad_reset(void)
{}
