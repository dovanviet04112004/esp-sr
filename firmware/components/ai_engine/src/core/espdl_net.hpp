/** One esp-dl network over an entry of the loaded image (KEHOACH 6.5): graph, tensors and streaming caches in
 * PSRAM, built once at load, then one run per hop. Knows no model by name.
 *  @ctx task | build allocates and blocks, at boot only; step and reset belong to the task that owns the
 * branch
 */
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "core/model_image.hpp"
#include "esp_err.h"

namespace dl {
class Model;
} // namespace dl

namespace ai {

constexpr size_t kRankMax = 4;

struct Int8Tensor {
    int8_t *data; // value = data[i] * 2^exponent; nullptr if unbuilt
    size_t elements;
    int exponent;
    size_t rank = 0;
    size_t dims[kRankMax] = {}; // esp-dl's layout: channels last
    int bits = 8;               // 16: data holds int16 values
};

class EspdlNet {
  public:
    EspdlNet() = default;
    EspdlNet(const EspdlNet &) = delete;
    EspdlNet &operator=(const EspdlNet &) = delete;

    /** Build the graph over blob, which must stay loaded, then run one step and reset, so every streaming
     * cache is allocated here and not on the first hop.
     *  @ret ESP_OK | ESP_ERR_INVALID_STATE built already | ESP_ERR_NO_MEM | ESP_ERR_NOT_SUPPORTED esp-dl
     * stopped
     */
    esp_err_t build(Blob blob, const char *name) noexcept;
    /** The graph's only input; empty when it has several, each then found by name. */
    Int8Tensor input() noexcept;
    /** The graph's only output; empty when it has several, each then found by name. */
    Int8Tensor output() noexcept;
    /** The input of that graph name; empty when the graph has none. */
    Int8Tensor input(const char *name) noexcept;
    /** The output of that graph name; empty when the graph has none. */
    Int8Tensor output(const char *name) noexcept;
    /** Up to max of the graph's outputs into out, in esp-dl's order of their names; how many it has. */
    size_t outputs(Int8Tensor *out, size_t max) noexcept;
    /** The int attribute named attribute of the first node, in topological order, that also carries an int
     * attribute named with; false when no node carries both.
     */
    bool node_int(const char *attribute, const char *with, int *value) noexcept;
    /** One run over what input() holds; streaming caches keep the earlier hops. A graph whose ops borrow
     * internal RAM gets it for the run only, and runs slower but alike when none is free
     * (KEHOACH 6.5).
     */
    esp_err_t step() noexcept;
    /** Clear every streaming cache, as after a gap in the frame sequence. */
    void reset() noexcept;
    /** Free the graph, ahead of the image entry it reads being dropped; build may run again after. */
    void release() noexcept;
    bool ready() const noexcept
    {
        return model_ != nullptr;
    }
    /** The graph itself, for a branch whose tensors are not all int8; nullptr if unbuilt. */
    dl::Model *model() const noexcept
    {
        return model_;
    }
    /** The internal RAM step lends its ops, for a run that bypasses step; 0 if unbuilt. */
    size_t loan_bytes() const noexcept
    {
        return loan_bytes_;
    }

  private:
    dl::Model *model_ = nullptr;
    const char *name_ = "";
    size_t loan_bytes_ = 0; // internal RAM its ops borrow a run
    bool loan_missed_ = false;
};

} // namespace ai
