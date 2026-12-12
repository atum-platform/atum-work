# Work screen preferences

The Atum sidebar now places its existing Work settings action between Search and New.
The project scope combobox stays available inside Search. The sliders button retains the Settings
accessible name and the host's Work destination, with the same standalone fallback. The generic
T3 utility footer still opens its own Settings. The Atum footer no longer duplicates this action.

The two header and bridge Chromium suites passed five cases with the Atum icon alias enabled.
The two broader project-filter and thread-header suites passed nine cases under their normal
fixture configuration. Combining those suites with the forced icon alias initially failed to
import ChatView. A fresh combined run with VITE_ATUM_WORK_BUILD=1 then passed all 14 tests across all four files. Typecheck and targeted lint passed. The change requires a later Work
archive and Desktop pin.
