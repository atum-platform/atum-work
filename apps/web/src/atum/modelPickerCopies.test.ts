import { describe, expect, it } from "vite-plus/test";

import digests from "../../../../atum-work/model-picker-digests.json";
import labelsText from "../../../../atum-work/model-picker-labels.json?raw";
import specText from "../../../../atum-work/model-picker-spec.json?raw";

describe("the model picker files shared with atum-desktop", () => {
  it("keeps the byte-identical copies atum-desktop holds", async () => {
    const sha256 = async (text: string) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
    expect(await sha256(specText)).toBe(digests["model-picker-spec.json"]);
    expect(await sha256(labelsText)).toBe(digests["model-picker-labels.json"]);
  });
});
