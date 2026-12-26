import { describe, expect, it } from "vite-plus/test";

import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

describe("provider auth return destinations (Atum)", () => {
  it("keeps Atum's focused provider setup: the instance and the machine, nothing else", () => {
    // Focus is inferred from the route plus instanceId, so no extra parameter needs to survive.
    expect(
      providerAuthReturnUrl(
        "http://127.0.0.1:41237/settings/providers?environmentId=this-mac&instanceId=codex&focus=1&code=secret#x",
      ),
    ).toBe("http://127.0.0.1:41237/settings/providers?environmentId=this-mac&instanceId=codex");
    expect(
      providerAuthReturnUrl(
        "http://127.0.0.1:41237/settings/providers?machine=this-mac&instanceId=codex&state=s",
      ),
    ).toBe("http://127.0.0.1:41237/settings/providers?machine=this-mac&instanceId=codex");
  });
});
