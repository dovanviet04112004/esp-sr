/** Build ChunkWeights and ChunkAttend for an .espdl node: a layer's attention weights over a chunk and the
 * chunks of context ahead of it, and the sums of a map by them, in integers alone (KEHOACH 3.12, 3.14).
 *  @ctx task | non-blocking | esp-dl's creator calls them while a dl::Model is built; its reset() empties
 * their context
 *  @ret the module, nullptr when the node lacks its sizes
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

dl::module::Module *chunk_weights_from(fbs::FbsModel *fbs_model, std::string node_name);

dl::module::Module *chunk_attend_from(fbs::FbsModel *fbs_model, std::string node_name);

} // namespace ai
