#include "core/espdl/ops/espdl_chunk_attention.hpp"

#include <algorithm>
#include <array>
#include <climits>
#include <cstdint>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#include "core/espdl/ops/espdl_float.hpp"
#include "dl_define.hpp"
#include "dl_module_base.hpp"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "fbs_model.hpp"

namespace ai {

namespace {

const char *TAG = "chunk_attention";

// As esp_ppq_patches.chunk_attention writes them: WEIGHT_BITS, log2 of STEPS_PER_NAT.
constexpr int kWeightBits = 15;
constexpr int kStepBits = 5;
constexpr int kRank = 3;
constexpr int kMaxWindow = 128;
constexpr int kMaxEach = 256;

// The frames a chunk sees of a map, oldest first; zero until as many have come since reset().
class Context {
  public:
    Context() = default;

    ~Context()
    {
        heap_caps_free(rows_);
    }

    Context(const Context &) = delete;
    Context &operator=(const Context &) = delete;

    bool init(int window, int channels) noexcept
    {
        rows_ = static_cast<int8_t *>(heap_caps_calloc(window, channels, MALLOC_CAP_SPIRAM));
        window_ = window;
        channels_ = channels;
        return rows_ != nullptr;
    }

    // Drop the oldest frames for as many new ones, whose rows the caller fills.
    int8_t *step(int frames) noexcept
    {
        const size_t kept = static_cast<size_t>(window_ - frames) * channels_;
        memmove(rows_, rows_ + static_cast<size_t>(frames) * channels_, kept);
        return rows_ + kept;
    }

    const int8_t *row(int at) const noexcept
    {
        return rows_ + static_cast<size_t>(at) * channels_;
    }

    void clear() noexcept
    {
        if (rows_ != nullptr) { memset(rows_, 0, static_cast<size_t>(window_) * channels_); }
    }

  private:
    int8_t *rows_ = nullptr;
    int window_ = 0;
    int channels_ = 0;
};

template <typename T> int32_t dot(const int8_t *a, const T *b, int count) noexcept
{
    int32_t sum = 0;
    for (int i = 0; i < count; i++) {
        sum += a[i] * b[i];
    }
    return sum;
}

// Inputs: every head's queries, keys and place queries, int8; the place table on the same grid
// [frames][heads] [window][place]; exp(-k / 32); both int16. Output: weights [1, T, heads * window], int16.
class ChunkWeights final : public dl::module::Module {
  public:
    ChunkWeights(const char *name, int heads, int query, int place, int window)
        : Module(name, dl::MODULE_NON_INPLACE, dl::QUANT_TYPE_SYMM_8BIT), heads_(heads), query_(query),
          place_(place), window_(window)
    {}

    std::vector<std::vector<int>> get_output_shape(std::vector<std::vector<int>> &input_shapes) override
    {
        return {{input_shapes[0][0], input_shapes[0][1], heads_ * window_}};
    }

    void forward(dl::ModelContext *context, dl::runtime_mode_t) override
    {
        dl::TensorBase *x = context->get_tensor(m_inputs_index[0]);
        dl::TensorBase *places = context->get_tensor(m_inputs_index[1]);
        dl::TensorBase *table = context->get_tensor(m_inputs_index[2]);
        if (!built_ && !build(x, places)) { return; }
        const int8_t *rows = x->get_element_ptr<int8_t>();
        const int16_t *place = places->get_element_ptr<int16_t>();
        int16_t *weights = context->get_tensor(m_outputs_index[0])->get_element_ptr<int16_t>();
        const int each = heads_ * query_;
        int8_t *keys = keys_.step(frames_);
        for (int t = 0; t < frames_; t++) {
            memcpy(keys + t * each, rows + t * channels_ + each, each);
        }
        std::array<int32_t, kMaxWindow> scores;
        for (int t = 0; t < frames_; t++) {
            const int8_t *row = rows + t * channels_;
            for (int h = 0; h < heads_; h++) {
                int32_t best = INT32_MIN;
                for (int w = 0; w < window_; w++) {
                    scores[w] = dot(row + h * query_, keys_.row(w) + h * query_, query_) +
                                dot(row + 2 * each + h * place_, place, place_);
                    best = std::max(best, scores[w]);
                    place += place_;
                }
                softmax(scores.data(), best, table->get_element_ptr<int16_t>(), table->get_size(), weights);
                weights += window_;
            }
        }
    }

    void reset() override
    {
        keys_.clear();
    }

    void print() override
    {
        ESP_LOGI(TAG, "weights of %d heads over %d frames", heads_, window_);
    }

    static dl::module::Module *deserialize(fbs::FbsModel *fbs_model, std::string node_name)
    {
        int heads = 0, query = 0, place = 0, window = 0;
        fbs_model->get_operation_attribute(node_name, "heads", heads);
        fbs_model->get_operation_attribute(node_name, "query", query);
        fbs_model->get_operation_attribute(node_name, "place", place);
        fbs_model->get_operation_attribute(node_name, "window", window);
        if (heads <= 0 || query <= 0 || place <= 0 || window <= 0 || window > kMaxWindow) {
            ESP_LOGE(TAG, "%s: ChunkWeights of %d heads, window %d", node_name.c_str(), heads, window);
            return nullptr;
        }
        return new ChunkWeights(node_name.c_str(), heads, query, place, window);
    }

  private:
    bool build(dl::TensorBase *x, dl::TensorBase *places)
    {
        const int channels = heads_ * (2 * query_ + place_);
        if (x->shape.size() != kRank || x->shape[0] != 1 || x->shape[1] > window_ ||
            x->shape[2] != channels || x->get_dtype() != dl::DATA_TYPE_INT8 ||
            places->get_dtype() != dl::DATA_TYPE_INT16 ||
            places->get_size() != x->shape[1] * heads_ * window_ * place_) {
            ESP_LOGE(TAG, "%s: x is not one int8 chunk of %d channels with a place table for it", name,
                     channels);
            return false;
        }
        if (!keys_.init(window_, heads_ * query_)) {
            ESP_LOGE(TAG, "%s: no memory for the keys of %d frames", name, window_);
            return false;
        }
        frames_ = x->shape[1];
        channels_ = channels;
        shift_ = -2 * x->get_exponent() - kStepBits;
        built_ = true;
        return true;
    }

    // Each score's distance below the best in steps of the table, then its share of the row.
    void softmax(const int32_t *scores, int32_t best, const int16_t *table, int size,
                 int16_t *weights) const noexcept
    {
        std::array<uint32_t, kMaxWindow> parts;
        uint32_t total = 0;
        for (int w = 0; w < window_; w++) {
            const int32_t below = best - scores[w];
            const int32_t step = shift_ > 0 ? (below + (1 << (shift_ - 1))) >> shift_ : below << -shift_;
            parts[w] = step < size ? table[step] : 0;
            total += parts[w];
        }
        for (int w = 0; w < window_; w++) {
            const uint32_t share = ((parts[w] << kWeightBits) + total / 2) / total;
            weights[w] = static_cast<int16_t>(std::min<uint32_t>(share, INT16_MAX));
        }
    }

    int heads_;
    int query_;
    int place_;
    int window_;
    int frames_ = 0;
    int channels_ = 0;
    int shift_ = 0; // of a score's grid to the table's
    Context keys_;
    bool built_ = false;
};

// Inputs: ChunkWeights' output, whose first heads the op reads, and an int8 map [1, T, C], each head its
// share of the channels. Output: the map's frames summed by the weights, on the output's int8 grid.
class ChunkAttend final : public dl::module::Module {
  public:
    ChunkAttend(const char *name, int heads, int window)
        : Module(name, dl::MODULE_NON_INPLACE, dl::QUANT_TYPE_SYMM_8BIT), heads_(heads), window_(window)
    {}

    std::vector<std::vector<int>> get_output_shape(std::vector<std::vector<int>> &input_shapes) override
    {
        return {input_shapes[1]};
    }

    void forward(dl::ModelContext *context, dl::runtime_mode_t) override
    {
        dl::TensorBase *weights = context->get_tensor(m_inputs_index[0]);
        dl::TensorBase *x = context->get_tensor(m_inputs_index[1]);
        dl::TensorBase *y = context->get_tensor(m_outputs_index[0]);
        if (!built_ && !build(weights, x, y)) { return; }
        memcpy(values_.step(frames_), x->get_element_ptr<int8_t>(), static_cast<size_t>(frames_) * channels_);
        const int each = channels_ / heads_;
        int8_t *out = y->get_element_ptr<int8_t>();
        std::array<int32_t, kMaxEach> sums;
        for (int t = 0; t < frames_; t++) {
            const int16_t *row = weights->get_element_ptr<int16_t>() + t * weights->shape.back();
            for (int h = 0; h < heads_; h++, row += window_) {
                std::fill_n(sums.begin(), each, 0);
                for (int w = 0; w < window_; w++) {
                    const int8_t *value = values_.row(w) + h * each;
                    for (int c = 0; c < each; c++) {
                        sums[c] += row[w] * value[c];
                    }
                }
                for (int c = 0; c < each; c++) {
                    *out++ = shift_round_to_s8(sums[c], shift_);
                }
            }
        }
    }

    void reset() override
    {
        values_.clear();
    }

    void print() override
    {
        ESP_LOGI(TAG, "sums by %d heads over %d frames", heads_, window_);
    }

    static dl::module::Module *deserialize(fbs::FbsModel *fbs_model, std::string node_name)
    {
        int heads = 0, window = 0;
        fbs_model->get_operation_attribute(node_name, "heads", heads);
        fbs_model->get_operation_attribute(node_name, "window", window);
        if (heads <= 0 || window <= 0 || window > kMaxWindow) {
            ESP_LOGE(TAG, "%s: ChunkAttend of %d heads, window %d", node_name.c_str(), heads, window);
            return nullptr;
        }
        return new ChunkAttend(node_name.c_str(), heads, window);
    }

  private:
    bool build(dl::TensorBase *weights, dl::TensorBase *x, dl::TensorBase *y)
    {
        const int channels = x->shape.size() == kRank ? x->shape[2] : 0;
        if (channels == 0 || x->shape[0] != 1 || x->shape[1] > window_ || channels % heads_ != 0 ||
            channels / heads_ > kMaxEach || x->get_dtype() != dl::DATA_TYPE_INT8 ||
            y->get_dtype() != dl::DATA_TYPE_INT8 || weights->get_dtype() != dl::DATA_TYPE_INT16 ||
            weights->shape.back() < heads_ * window_) {
            ESP_LOGE(TAG, "%s: not an int8 map for %d heads with int16 weights", name, heads_);
            return false;
        }
        if (!values_.init(window_, channels)) {
            ESP_LOGE(TAG, "%s: no memory for the values of %d frames", name, window_);
            return false;
        }
        frames_ = x->shape[1];
        channels_ = channels;
        shift_ = kWeightBits + y->get_exponent() - x->get_exponent();
        built_ = true;
        return true;
    }

    int heads_;
    int window_;
    int frames_ = 0;
    int channels_ = 0;
    int shift_ = 0; // of a sum's grid to the output's
    Context values_;
    bool built_ = false;
};

} // namespace

dl::module::Module *chunk_weights_from(fbs::FbsModel *fbs_model, std::string node_name)
{
    return ChunkWeights::deserialize(fbs_model, std::move(node_name));
}

dl::module::Module *chunk_attend_from(fbs::FbsModel *fbs_model, std::string node_name)
{
    return ChunkAttend::deserialize(fbs_model, std::move(node_name));
}

} // namespace ai
