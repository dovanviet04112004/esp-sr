/** Build BiasNorm for one .espdl node: Zipformer's norm, each frame over the root mean square of itself less
 * a learned bias a channel, times a scale a channel (KEHOACH 3.12).
 *  @ctx task | non-blocking | esp-dl's creator calls it while a dl::Model is built
 *  @ret the module, nullptr when the node is not int8 over the last axis
 */
#pragma once

#include <string>

namespace dl::module {
class Module;
} // namespace dl::module

namespace fbs {
class FbsModel;
} // namespace fbs

namespace ai {

dl::module::Module *bias_norm_from(fbs::FbsModel *fbs_model, std::string node_name);

} // namespace ai
