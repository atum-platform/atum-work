// Validates that every mapped Lucide icon in atum-icon-map.json resolves to a glyph in phosphor-icons.json.
// Icon exports are served virtually at build/test time by apps/web/vite/atumIcons.mjs.
import { generateAtumIconsModule } from "../vite/atumIcons.mjs";

const source = generateAtumIconsModule();
const count = (source.match(/^export const \w+ = /gm) ?? []).length;
process.stdout.write(`Validated Atum virtual icon module (${count} exports).\n`);
