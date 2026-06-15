import { describe, it, expect } from "vitest";
import { buildInlineUrl } from "../src/commands/extract.js";

const BASE = "https://api.beauty-diagram.com";
const SRC = "flowchart LR\n  A --> B";

describe("buildInlineUrl — bg query param", () => {
  it("forwards any bg in the embed URL — white / dark / transparent, not only transparent", () => {
    for (const bg of ["white", "dark", "transparent", "theme"]) {
      expect(buildInlineUrl(BASE, SRC, undefined, bg)).toContain(`&bg=${bg}`);
    }
  });

  it("omits the bg query when bg is unset", () => {
    expect(buildInlineUrl(BASE, SRC, undefined, undefined)).not.toContain("&bg=");
  });

  it("url-encodes the bg value", () => {
    // defensive: a future/odd value must not break the URL
    expect(buildInlineUrl(BASE, SRC, undefined, "a b")).toContain("&bg=a%20b");
  });
});
