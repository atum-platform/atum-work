import { describe, expect, it } from "vite-plus/test";

import { atumModelDisplayName, atumUpstreamModelId, projectAtumModels } from "./atumModels.ts";

describe("atumModels", () => {
  it("resolves legacy binh-minh and default aliases to GPT-6 Luna display and upstream id", () => {
    expect(atumModelDisplayName("atum-managed:binh-minh")).toBe("GPT-6 Luna");
    expect(atumModelDisplayName("binh-minh")).toBe("GPT-6 Luna");
    expect(atumModelDisplayName("atum-managed:default")).toBe("GPT-6 Luna");
    expect(atumUpstreamModelId("atum-managed:binh-minh")).toBe("openai/gpt-6-luna");
    expect(atumUpstreamModelId("atum-managed:nguyet-thuc")).toBe("openai/gpt-6-luna");
  });

  it("attaches legacy binh-minh and default aliases when projecting nguyet-thuc", () => {
    const projected = projectAtumModels([
      {
        slug: "atum-managed:nguyet-thuc",
        name: "Old ACP label",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "atum-managed:nhat-thuc",
        name: "Old ACP label",
        isCustom: false,
        capabilities: null,
      },
    ]);

    expect(projected[0]).toMatchObject({
      slug: "atum-managed:nguyet-thuc",
      name: "GPT-6 Luna",
      aliases: expect.arrayContaining([
        "atum-managed:binh-minh",
        "binh-minh",
        "atum-managed:default",
        "default",
      ]),
    });
    expect(projected[1]?.aliases).toBeUndefined();
  });
});
