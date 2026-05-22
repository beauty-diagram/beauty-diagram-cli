// __tests__/share-cache.test.ts
//
// Unit tests for the file-based share-token cache used by `bd extract --share`.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

import {
  ownerTag,
  sourceCacheKey,
  getCachedShareToken,
  setCachedShareToken,
  shareCacheFilePath,
  buildShareEmbedUrl,
  parseShareEmbedUrl,
} from "../src/lib/share-cache.js";

let tmp: string;
let originalEnv: string | undefined;

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "bd-share-cache-test-"));
  originalEnv = process.env.BD_SHARE_CACHE_FILE;
  process.env.BD_SHARE_CACHE_FILE = path.join(tmp, "share-tokens.json");
});

afterEach(() => {
  if (originalEnv === undefined) delete process.env.BD_SHARE_CACHE_FILE;
  else process.env.BD_SHARE_CACHE_FILE = originalEnv;
  rmSync(tmp, { recursive: true, force: true });
});

describe("ownerTag", () => {
  it("is deterministic for the same key", () => {
    expect(ownerTag("bd_live_abc")).toBe(ownerTag("bd_live_abc"));
  });

  it("differs for different keys", () => {
    expect(ownerTag("bd_live_abc")).not.toBe(ownerTag("bd_live_xyz"));
  });

  it("returns a 12-char lowercase hex string", () => {
    const tag = ownerTag("bd_live_abc");
    expect(tag).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("sourceCacheKey", () => {
  it("is deterministic", () => {
    const a = sourceCacheKey("graph TD\nA-->B", "modern", "mermaid");
    const b = sourceCacheKey("graph TD\nA-->B", "modern", "mermaid");
    expect(a).toBe(b);
  });

  it("differs when theme changes", () => {
    const a = sourceCacheKey("graph TD\nA-->B", "modern", "mermaid");
    const b = sourceCacheKey("graph TD\nA-->B", "classic", "mermaid");
    expect(a).not.toBe(b);
  });

  it("differs when format changes", () => {
    const a = sourceCacheKey("A->B", undefined, "mermaid");
    const b = sourceCacheKey("A->B", undefined, "plantuml");
    expect(a).not.toBe(b);
  });

  it("treats undefined theme the same way each call", () => {
    const a = sourceCacheKey("X", undefined, "mermaid");
    const b = sourceCacheKey("X", undefined, "mermaid");
    expect(a).toBe(b);
  });
});

describe("get / set roundtrip", () => {
  it("returns null when key has never been set", () => {
    expect(getCachedShareToken("bd_live_abc", "src", undefined, "mermaid")).toBeNull();
  });

  it("returns the stored token after set", () => {
    setCachedShareToken("bd_live_abc", "src", "modern", "mermaid", "Xs4PqM2NkL8t");
    expect(getCachedShareToken("bd_live_abc", "src", "modern", "mermaid")).toBe("Xs4PqM2NkL8t");
  });

  it("isolates cache per owner (different api keys never share entries)", () => {
    setCachedShareToken("bd_live_alice", "src", undefined, "mermaid", "AliceToken1");
    setCachedShareToken("bd_live_bob", "src", undefined, "mermaid", "BobToken2222");
    expect(getCachedShareToken("bd_live_alice", "src", undefined, "mermaid")).toBe("AliceToken1");
    expect(getCachedShareToken("bd_live_bob", "src", undefined, "mermaid")).toBe("BobToken2222");
  });

  it("isolates cache per source (same key, different source)", () => {
    setCachedShareToken("bd_live_abc", "src1", undefined, "mermaid", "Token1______");
    setCachedShareToken("bd_live_abc", "src2", undefined, "mermaid", "Token2______");
    expect(getCachedShareToken("bd_live_abc", "src1", undefined, "mermaid")).toBe("Token1______");
    expect(getCachedShareToken("bd_live_abc", "src2", undefined, "mermaid")).toBe("Token2______");
  });

  it("writes a JSON file at the BD_SHARE_CACHE_FILE path", () => {
    setCachedShareToken("bd_live_abc", "src", undefined, "mermaid", "TokenABC1234");
    const file = shareCacheFilePath();
    expect(existsSync(file)).toBe(true);
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    expect(typeof parsed).toBe("object");
  });

  it("handles a corrupt cache file as empty cache", () => {
    const file = shareCacheFilePath();
    require("node:fs").mkdirSync(path.dirname(file), { recursive: true });
    require("node:fs").writeFileSync(file, "not json {{{");
    expect(getCachedShareToken("bd_live_abc", "src", undefined, "mermaid")).toBeNull();
    // Should be able to recover by writing.
    setCachedShareToken("bd_live_abc", "src", undefined, "mermaid", "RecoveredXYZ");
    expect(getCachedShareToken("bd_live_abc", "src", undefined, "mermaid")).toBe("RecoveredXYZ");
  });
});

describe("buildShareEmbedUrl", () => {
  it("builds the canonical /v1/share/<token>.svg URL", () => {
    expect(buildShareEmbedUrl("https://api.beauty-diagram.com", "Xs4PqM2NkL8t")).toBe(
      "https://api.beauty-diagram.com/v1/share/Xs4PqM2NkL8t.svg",
    );
  });

  it("trims trailing slashes on the base URL", () => {
    expect(buildShareEmbedUrl("https://api.beauty-diagram.com///", "abc")).toBe(
      "https://api.beauty-diagram.com/v1/share/abc.svg",
    );
  });
});

describe("parseShareEmbedUrl", () => {
  it("returns the token for a valid share URL", () => {
    expect(parseShareEmbedUrl("https://api.beauty-diagram.com/v1/share/Xs4PqM2NkL8t.svg")).toBe(
      "Xs4PqM2NkL8t",
    );
  });

  it("returns null for an anonymous beautify URL", () => {
    expect(
      parseShareEmbedUrl("https://api.beauty-diagram.com/v1/beautify.svg?source=abc"),
    ).toBeNull();
  });

  it("returns null for a malformed URL", () => {
    expect(parseShareEmbedUrl("not a url")).toBeNull();
  });

  it("rejects tokens that are not exactly 12 base62 chars", () => {
    expect(parseShareEmbedUrl("https://api.beauty-diagram.com/v1/share/short.svg")).toBeNull();
    expect(
      parseShareEmbedUrl(
        "https://api.beauty-diagram.com/v1/share/way_too_long_to_be_a_token.svg",
      ),
    ).toBeNull();
  });
});
