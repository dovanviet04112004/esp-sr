#include "core/espdl/ops/espdl_lstm_cell.hpp"
#include "core/espdl/kernels/espdl_kernels.hpp"
#include "core/espdl/runtime/espdl_preload.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#include "dl_module_base.hpp"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "espdl_chip_kernels.h"
#include "fbs_model.hpp"

namespace ai {

namespace {

const char *TAG = "lstm_cell";

constexpr int kGates = 4;
constexpr int kLanes = 8;
constexpr int kBiasBlockBytes = 64;
constexpr int kLaneBytes = 5;
constexpr int kLanesPerHalf = 4;
constexpr int kHalfBytes = 32;
// A chunk of weights is a quarter of the dcache at 128 inputs: one preload region (ADR-0026).
constexpr int kChunkBlocks = 16;
constexpr int kAhead = 2;
constexpr size_t kVectorAlignBytes = 16;

enum Input {
    kX = 0,
    kH,
    kC,
    kWih,
    kBih,
    kWhh,
    kBhh,
    kWout,
    kBout,
    kSigmoid,
    kTanh,
    kTanhC,
    kSigmoidP,
    kInputs
};
enum Output { kP = 0, kHNext, kCNext };
enum Shift { kIh = 0, kHh, kFc, kIg, kHo, kOut, kShifts };

const char *const kShiftNames[kShifts] = {"shift_ih", "shift_hh", "shift_fc",
                                          "shift_ig", "shift_h",  "shift_out"};

// Inputs as esp_ppq_patches.lstm_cell_from lays them: x, h, c; gate weights [4h / 8][h][8] int8 and int64
// biases for x and h; the head's int16 weights and int64 bias; four int16 tables of 65536 / step + 1 entries.
class LstmCell final : public dl::module::Module {
  public:
    LstmCell(const char *name, int hidden, int lut_shift, const std::array<int, kShifts> &shifts)
        : Module(name, dl::MODULE_NON_INPLACE, dl::QUANT_TYPE_SYMM_16BIT), hidden_(hidden),
          lut_shift_(lut_shift), shifts_(shifts)
    {}

    ~LstmCell() override
    {
        heap_caps_free(gates_);
        heap_caps_free(biases_[0]);
        heap_caps_free(biases_[1]);
    }

    LstmCell(const LstmCell &) = delete;
    LstmCell &operator=(const LstmCell &) = delete;

    std::vector<std::vector<int>> get_output_shape(std::vector<std::vector<int>> &) override
    {
        return {{1, 1}, {1, hidden_}, {1, hidden_}};
    }

    void forward(dl::ModelContext *context, dl::runtime_mode_t) override
    {
        if (!built_ && !build(context)) { return; }
        gate_products(context);
        const int16_t *c = in16(context, kC);
        int16_t *c_next = out16(context, kCNext);
        int16_t *h_next = out16(context, kHNext);
        int16_t *i = gates_;
        int16_t *f = gates_ + hidden_;
        int16_t *g = gates_ + 2 * hidden_;
        int16_t *o = gates_ + 3 * hidden_;
        ai_engine_lut_s16(i, 2 * hidden_, middle(context, kSigmoid), lut_shift_);
        ai_engine_lut_s16(g, hidden_, middle(context, kTanh), lut_shift_);
        ai_engine_lut_s16(o, hidden_, middle(context, kSigmoid), lut_shift_);
        for (int j = 0; j < hidden_; j++) {
            const int16_t kept = chip_round16(static_cast<int32_t>(f[j]) * c[j], shifts_[kFc]);
            const int16_t added = chip_round16(static_cast<int32_t>(i[j]) * g[j], shifts_[kIg]);
            c_next[j] = chip_adds16(kept, added);
        }
        // g has been read: it holds tanh(c_next) for the output gate.
        std::memcpy(g, c_next, hidden_ * sizeof(int16_t));
        ai_engine_lut_s16(g, hidden_, middle(context, kTanhC), lut_shift_);
        const int16_t *w_out = in16(context, kWout);
        int64_t acc = context->get_tensor(m_inputs_index[kBout])->get_element_ptr<int64_t>()[0];
        for (int j = 0; j < hidden_; j++) {
            h_next[j] = chip_round16(static_cast<int32_t>(o[j]) * g[j], shifts_[kHo]);
            acc += static_cast<int32_t>(w_out[j]) * (h_next[j] > 0 ? h_next[j] : 0);
        }
        int16_t *p = out16(context, kP);
        p[0] = chip_round16(acc, shifts_[kOut]);
        ai_engine_lut_s16(p, 1, middle(context, kSigmoidP), lut_shift_);
    }

    void print() override
    {
        ESP_LOGI(TAG, "hidden: %d, table shift: %d, quant_type: %s.", hidden_, lut_shift_,
                 dl::quant_type_to_string(quant_type));
    }

    static dl::module::Module *deserialize(fbs::FbsModel *fbs_model, std::string node_name)
    {
        int hidden = 0;
        int lut_shift = -1;
        std::array<int, kShifts> shifts = {};
        dl::quant_type_t quant_type = dl::QUANT_TYPE_NONE;
        fbs_model->get_operation_attribute(node_name, "hidden", hidden);
        fbs_model->get_operation_attribute(node_name, "lut_shift", lut_shift);
        fbs_model->get_operation_attribute(node_name, "quant_type", quant_type);
        bool fits = quant_type == dl::QUANT_TYPE_SYMM_16BIT && hidden > 0 && hidden % kLanes == 0 &&
                    lut_shift >= 0 && lut_shift < 16;
        for (int s = 0; s < kShifts; s++) {
            shifts[s] = -1;
            fbs_model->get_operation_attribute(node_name, kShiftNames[s], shifts[s]);
            fits = fits && shifts[s] >= (s == kIh || s == kHh ? 1 : 0);
        }
        if (!fits) {
            ESP_LOGE(
                TAG,
                "%s: only an int16 cell of whole vectors with its shifts and table step runs as LstmCell",
                node_name.c_str());
            return nullptr;
        }
        return new LstmCell(node_name.c_str(), hidden, lut_shift, shifts);
    }

  private:
    static bool aligned(const void *p) noexcept
    {
        return reinterpret_cast<uintptr_t>(p) % kVectorAlignBytes == 0;
    }

    const int16_t *in16(dl::ModelContext *context, int k) const
    {
        return context->get_tensor(m_inputs_index[k])->get_element_ptr<int16_t>();
    }

    int16_t *out16(dl::ModelContext *context, int k) const
    {
        return context->get_tensor(m_outputs_index[k])->get_element_ptr<int16_t>();
    }

    const int16_t *middle(dl::ModelContext *context, int k) const
    {
        return in16(context, k) + (1 << (15 - lut_shift_));
    }

    // The gates as two products of 4 * hidden outputs, the one of h added onto the one of x, the weights
    // coming from PSRAM while the chunk ahead of them computes (ADR-0026).
    void gate_products(dl::ModelContext *context)
    {
        const int16_t *ins[2] = {in16(context, kX), in16(context, kH)};
        const int8_t *weights[2] = {context->get_tensor(m_inputs_index[kWih])->get_element_ptr<int8_t>(),
                                    context->get_tensor(m_inputs_index[kWhh])->get_element_ptr<int8_t>()};
        const int blocks = kGates * hidden_ / kLanes;
        const int chunks = (blocks + kChunkBlocks - 1) / kChunkBlocks;
        const size_t block_bytes = static_cast<size_t>(hidden_) * kLanes;
        auto chunk_at = [&](int k) {
            return weights[k / chunks] + (k % chunks) * kChunkBlocks * block_bytes;
        };
        auto chunk_blocks = [&](int k) {
            const int left = blocks - (k % chunks) * kChunkBlocks;
            return left < kChunkBlocks ? left : kChunkBlocks;
        };
        Preload preload(false);
        for (int k = 1; k <= kAhead && k < 2 * chunks; k++) {
            preload.add(chunk_at(k), chunk_blocks(k) * block_bytes);
        }
        preload.pump();
        for (int k = 0; k < 2 * chunks; k++) {
            const int m = k / chunks;
            const int first = (k % chunks) * kChunkBlocks;
            const int32_t run[] = {
                chunk_blocks(k), hidden_, shifts_[m == 0 ? kIh : kHh],
                static_cast<int32_t>(reinterpret_cast<intptr_t>(biases_[m] + first * kBiasBlockBytes)), m};
            ai_engine_gemv_w8a16(gates_ + first * kLanes, ins[m], chunk_at(k), run);
            if (k + kAhead + 1 < 2 * chunks) {
                preload.add(chunk_at(k + kAhead + 1), chunk_blocks(k + kAhead + 1) * block_bytes);
            }
            preload.pump();
        }
        preload.finish();
    }

    // An int64 bias of n outputs in reset_bias_layout's int16 order: 40 bits a lane, 4 lanes a 32-byte half.
    static int8_t *bias_lanes(const int64_t *bias, int n)
    {
        auto *out = static_cast<int8_t *>(
            heap_caps_aligned_calloc(kVectorAlignBytes, n / kLanes, kBiasBlockBytes, MALLOC_CAP_SPIRAM));
        if (out == nullptr) { return nullptr; }
        for (int o = 0; o < n; o++) {
            uint8_t *at = reinterpret_cast<uint8_t *>(out) + (o / kLanes) * kBiasBlockBytes +
                          (o % kLanes / kLanesPerHalf) * kHalfBytes + (o % kLanesPerHalf) * kLaneBytes;
            for (int b = 0; b < kLaneBytes; b++) {
                at[b] = static_cast<uint8_t>(static_cast<uint64_t>(bias[o]) >> (8 * b));
            }
        }
        return out;
    }

    bool build(dl::ModelContext *context)
    {
        const int gates = kGates * hidden_;
        const int entries = (1 << (16 - lut_shift_)) + 1;
        auto size_of = [&](int k) { return context->get_tensor(m_inputs_index[k])->get_size(); };
        auto dtype_of = [&](int k) { return context->get_tensor(m_inputs_index[k])->get_dtype(); };
        bool fits = m_inputs_index.size() == kInputs;
        for (int k : {kX, kH, kC}) {
            fits = fits && size_of(k) == hidden_ && dtype_of(k) == dl::DATA_TYPE_INT16 &&
                   aligned(in16(context, k));
        }
        for (int k : {kWih, kWhh}) {
            fits = fits && size_of(k) == gates * hidden_ && dtype_of(k) == dl::DATA_TYPE_INT8 &&
                   aligned(context->get_tensor(m_inputs_index[k])->get_element_ptr());
        }
        for (int k : {kBih, kBhh}) {
            fits = fits && size_of(k) == gates && dtype_of(k) == dl::DATA_TYPE_INT64;
        }
        fits = fits && size_of(kWout) == hidden_ && dtype_of(kWout) == dl::DATA_TYPE_INT16 &&
               size_of(kBout) == 1 && dtype_of(kBout) == dl::DATA_TYPE_INT64;
        for (int k : {kSigmoid, kTanh, kTanhC, kSigmoidP}) {
            fits = fits && size_of(k) == entries && dtype_of(k) == dl::DATA_TYPE_INT16;
        }
        if (!fits) {
            ESP_LOGE(TAG, "%s: inputs not laid for a cell of %d and tables of %d entries", name, hidden_,
                     entries);
            return false;
        }
        gates_ = static_cast<int16_t *>(
            heap_caps_aligned_calloc(kVectorAlignBytes, gates, sizeof(int16_t), MALLOC_CAP_SPIRAM));
        biases_[0] = bias_lanes(context->get_tensor(m_inputs_index[kBih])->get_element_ptr<int64_t>(), gates);
        biases_[1] = bias_lanes(context->get_tensor(m_inputs_index[kBhh])->get_element_ptr<int64_t>(), gates);
        if (gates_ == nullptr || biases_[0] == nullptr || biases_[1] == nullptr) {
            ESP_LOGE(TAG, "%s: no memory for the gates and biases of a cell of %d", name, hidden_);
            return false;
        }
        built_ = true;
        return true;
    }

    int hidden_;
    int lut_shift_;
    std::array<int, kShifts> shifts_;
    int16_t *gates_ = nullptr;            // i, f, g, o: 4 * hidden int16
    std::array<int8_t *, 2> biases_ = {}; // of x, of h, in reset_bias_layout's int16 order
    bool built_ = false;
};

} // namespace

dl::module::Module *lstm_cell_from(fbs::FbsModel *fbs_model, std::string node_name)
{
    return LstmCell::deserialize(fbs_model, std::move(node_name));
}

} // namespace ai
