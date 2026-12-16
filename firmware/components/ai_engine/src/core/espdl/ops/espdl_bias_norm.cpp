#include "core/espdl/ops/espdl_bias_norm.hpp"

#include <cmath>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>

#include "core/espdl/ops/espdl_float.hpp"
#include "dl_base_norm.hpp"
#include "dl_define.hpp"
#include "dl_module_base.hpp"
#include "esp_log.h"
#include "fbs_model.hpp"

namespace ai {

namespace {

const char *TAG = "bias_norm";

// Inputs as esp_ppq_patches.bias_norm_from leaves them: x int8, scale float32, bias int16 on a grid as much
// finer than x's as keeps a frame's squares within uint32. In place as esp-dl's RMSNormalization.
class BiasNorm final : public dl::module::Module {
  public:
    BiasNorm(const char *name, float epsilon)
        : Module(name, dl::MODULE_INPLACE_CHANGED_BUFFER, dl::QUANT_TYPE_SYMM_8BIT), epsilon_(epsilon)
    {}

    std::vector<std::vector<int>> get_output_shape(std::vector<std::vector<int>> &input_shapes) override
    {
        return {input_shapes[0]};
    }

    void forward(dl::ModelContext *context, dl::runtime_mode_t) override
    {
        dl::TensorBase *x = context->get_tensor(m_inputs_index[0]);
        dl::TensorBase *y = context->get_tensor(m_outputs_index[0]);
        if (!built_ && !build(context, x, y)) { return; }
        float *scale = context->get_tensor(m_inputs_index[1])->get_element_ptr<float>();
        const int16_t *bias = context->get_tensor(m_inputs_index[2])->get_element_ptr<int16_t>();
        int8_t *xs = x->get_element_ptr<int8_t>();
        int8_t *ys = y->get_element_ptr<int8_t>();
        for (int p = 0; p < frames_; p++, xs += channels_, ys += channels_) {
            float rms = divide(1.0f, sqrtf(fmaf(squares_of(xs, bias), per_value_, epsilon_))) * rescale_;
            dl::base::rms_norm(ys, xs, scale, &rms, channels_);
        }
    }

    void print() override
    {
        ESP_LOGI(TAG, "epsilon: %g, quant_type: %s.", static_cast<double>(epsilon_),
                 dl::quant_type_to_string(quant_type));
    }

    static dl::module::Module *deserialize(fbs::FbsModel *fbs_model, std::string node_name)
    {
        int axis = 0;
        float epsilon = 0.0f;
        dl::quant_type_t quant_type = dl::QUANT_TYPE_NONE;
        fbs_model->get_operation_attribute(node_name, "axis", axis);
        fbs_model->get_operation_attribute(node_name, "epsilon", epsilon);
        fbs_model->get_operation_attribute(node_name, "quant_type", quant_type);
        if (quant_type != dl::QUANT_TYPE_SYMM_8BIT || axis != -1) {
            ESP_LOGE(TAG, "%s: only an int8 norm over the last axis runs as BiasNorm", node_name.c_str());
            return nullptr;
        }
        return new BiasNorm(node_name.c_str(), epsilon);
    }

  private:
    bool build(dl::ModelContext *context, dl::TensorBase *x, dl::TensorBase *y)
    {
        constexpr size_t kInputs = 3;
        const int n = x->shape.empty() ? 0 : x->shape.back();
        dl::TensorBase *scale =
            m_inputs_index.size() == kInputs ? context->get_tensor(m_inputs_index[1]) : nullptr;
        dl::TensorBase *bias =
            m_inputs_index.size() == kInputs ? context->get_tensor(m_inputs_index[2]) : nullptr;
        if (n <= 0 || scale == nullptr || bias == nullptr || scale->get_size() != n ||
            bias->get_size() != n || x->get_dtype() != dl::DATA_TYPE_INT8 ||
            y->get_dtype() != dl::DATA_TYPE_INT8 || scale->get_dtype() != dl::DATA_TYPE_FLOAT ||
            bias->get_dtype() != dl::DATA_TYPE_INT16 || bias->get_exponent() > x->get_exponent() ||
            x->shape != y->shape) {
            ESP_LOGE(TAG, "%s: not an int8 norm of %d values with a scale and an int16 bias", name, n);
            return false;
        }
        const float bias_step = DL_SCALE(bias->get_exponent());
        channels_ = n;
        frames_ = x->get_size() / n;
        x_step_ = 1 << (x->get_exponent() - bias->get_exponent());
        per_value_ = divide(1.0f, static_cast<float>(n)) * (bias_step * bias_step);
        rescale_ = DL_SCALE(x->get_exponent()) * DL_RESCALE(y->get_exponent());
        built_ = true;
        return true;
    }

    float squares_of(const int8_t *frame, const int16_t *bias) const noexcept
    {
        uint32_t sum = 0;
        for (int c = 0; c < channels_; c++) {
            const uint32_t apart = static_cast<uint32_t>(frame[c] * x_step_ - bias[c]);
            sum += apart * apart;
        }
        return static_cast<float>(sum);
    }

    float epsilon_;
    float per_value_ = 0.0f; // a squared bias step over the channels
    float rescale_ = 0.0f;   // x's step over y's
    int x_step_ = 1;         // x's step in the bias's
    int channels_ = 0;
    int frames_ = 0;
    bool built_ = false;
};

} // namespace

dl::module::Module *bias_norm_from(fbs::FbsModel *fbs_model, std::string node_name)
{
    return BiasNorm::deserialize(fbs_model, std::move(node_name));
}

} // namespace ai
