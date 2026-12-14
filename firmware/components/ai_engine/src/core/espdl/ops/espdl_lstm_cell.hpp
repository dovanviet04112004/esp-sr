/** Build LstmCell for one .espdl node: an LSTM cell's W8A16 gate products, its gates and state and the
 * probability head after it, each integer as esp-dl's own ops compute it (KEHOACH 3.14 step 2.5).
 *  @ctx task | non-blocking | esp-dl's creator calls it while a dl::Model is built
 *  @ret the module, nullptr when the node is not int16 or lacks its sizes and shifts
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

dl::module::Module *lstm_cell_from(fbs::FbsModel *fbs_model, std::string node_name);

} // namespace ai
