import { describe, expect, it, vi } from "vitest";
import { runEmbedUrl } from "../../src/commands/embed-url.js";
import { INLINE_SIZE_CAP } from "../../src/lib/inline-cap.js";

describe("bd embed-url", () => {
  it("prints both inline URL and share-mode hint when --share is not set", async () => {
    const log = vi.fn();
    await runEmbedUrl({
      file: "/dev/stdin",
      sourceText: "graph TD\n  A-->B",
      theme: undefined,
      share: false,
      apiBaseUrl: "https://api.beauty-diagram.com",
      runShare: vi.fn(),
      log,
    });
    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain("https://api.beauty-diagram.com/v1/beautify.svg?source=");
    expect(output).toContain("Saved share embed");
    expect(output).toContain("bd share");
  });

  it("includes theme query param when --theme is passed", async () => {
    const log = vi.fn();
    await runEmbedUrl({
      file: "/dev/stdin",
      sourceText: "graph TD\n  A-->B",
      theme: "atlas",
      share: false,
      apiBaseUrl: "https://api.beauty-diagram.com",
      runShare: vi.fn(),
      log,
    });
    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain("&theme=atlas");
  });

  it("with --share, runs share flow and prints only the share URL", async () => {
    const log = vi.fn();
    const runShare = vi.fn().mockResolvedValue({ shareToken: "abc12345" });
    await runEmbedUrl({
      file: "/dev/stdin",
      sourceText: "graph TD\n  A-->B",
      theme: undefined,
      share: true,
      apiBaseUrl: "https://api.beauty-diagram.com",
      runShare,
      log,
    });
    expect(runShare).toHaveBeenCalledOnce();
    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain("https://api.beauty-diagram.com/v1/share/abc12345.svg");
    expect(output).not.toContain("Saved share embed (clean");
  });

  it("rejects share tokens that contain path-injection characters", async () => {
    const log = vi.fn();
    const runShare = vi.fn().mockResolvedValue({ shareToken: "abc/../etc/passwd" });
    await expect(
      runEmbedUrl({
        file: "/dev/stdin",
        sourceText: "graph TD\n  A-->B",
        theme: undefined,
        share: true,
        apiBaseUrl: "https://api.beauty-diagram.com",
        runShare,
        log,
      }),
    ).rejects.toThrow(/share token/i);
  });

  it("base64-encodes the source for inline URL", async () => {
    const log = vi.fn();
    await runEmbedUrl({
      file: "/dev/stdin",
      sourceText: "graph TD\n  A-->B",
      theme: undefined,
      share: false,
      apiBaseUrl: "https://api.beauty-diagram.com",
      runShare: vi.fn(),
      log,
    });
    const output = log.mock.calls.flat().join("\n");
    const match = output.match(/source=([A-Za-z0-9_-]+)/);
    expect(match).not.toBeNull();
    const decoded = Buffer.from(match![1], "base64url").toString("utf8");
    expect(decoded).toContain("graph TD");
  });

  // Regression: `bd embed-url` printed an inline URL at any size, so an
  // over-cap source produced a link that 413s (or, past Node's 16 KB request
  // head limit, dies at ingress with a bare 431). `bd extract` already
  // refused; this command silently did not.
  describe("inline size cap", () => {
    const oversize = "graph TD\n" + "A-->B\n".repeat(INLINE_SIZE_CAP);

    it("refuses to print an inline URL that exceeds the cap", async () => {
      const log = vi.fn();
      await expect(
        runEmbedUrl({
          file: "big.mmd",
          sourceText: oversize,
          theme: undefined,
          share: false,
          apiBaseUrl: "https://api.beauty-diagram.com",
          runShare: vi.fn(),
          log,
        }),
      ).rejects.toThrow(/exceeds/i);
      expect(log.mock.calls.flat().join("\n")).not.toContain("beautify.svg");
    });

    it("names the cap and points at --share", async () => {
      await expect(
        runEmbedUrl({
          file: "big.mmd",
          sourceText: oversize,
          theme: undefined,
          share: false,
          apiBaseUrl: "https://api.beauty-diagram.com",
          runShare: vi.fn(),
          log: vi.fn(),
        }),
      ).rejects.toThrow(/--share/);
    });

    it("still allows an over-cap source through --share (no URL length limit)", async () => {
      const log = vi.fn();
      await runEmbedUrl({
        file: "big.mmd",
        sourceText: oversize,
        theme: undefined,
        share: true,
        apiBaseUrl: "https://api.beauty-diagram.com",
        runShare: vi.fn().mockResolvedValue({ shareToken: "abc123XYZ789" }),
        log,
      });
      expect(log.mock.calls.flat().join("\n")).toContain("/v1/share/abc123XYZ789.svg");
    });

    it("allows a source exactly at the cap", async () => {
      const log = vi.fn();
      await runEmbedUrl({
        file: "atcap.mmd",
        sourceText: "x".repeat(INLINE_SIZE_CAP),
        theme: undefined,
        share: false,
        apiBaseUrl: "https://api.beauty-diagram.com",
        runShare: vi.fn(),
        log,
      });
      expect(log.mock.calls.flat().join("\n")).toContain("beautify.svg");
    });
  });
});
