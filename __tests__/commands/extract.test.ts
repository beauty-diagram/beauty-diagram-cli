// __tests__/commands/extract.test.ts
//
// Tests for `bd extract` covering both inline (default) and sidecar modes.

import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

// ---------------------------------------------------------------------------
// Module-level mocks — must be declared before any imports that transitively
// load the mocked modules.
// ---------------------------------------------------------------------------

// Shared postRaw mock so sidecar tests can spy on calls.
const mockPostRaw = vi.fn().mockResolvedValue({ body: "<svg>mock</svg>", headers: {} });
// Shared postJson mock so share tests can spy and configure responses.
const mockPostJson = vi.fn();

// Mock the API client so sidecar / share tests never hit the network.
// Must use a real class (not arrow fn) so `new ApiClient(...)` works.
vi.mock("../../src/lib/api-client.js", () => {
  class ApiClient {
    postRaw: ReturnType<typeof vi.fn>;
    postBinary: ReturnType<typeof vi.fn>;
    postJson: ReturnType<typeof vi.fn>;
    getJson: ReturnType<typeof vi.fn>;
    constructor() {
      this.postRaw = mockPostRaw;
      this.postBinary = vi.fn().mockResolvedValue({ body: new Uint8Array(), headers: {} });
      this.postJson = mockPostJson;
      this.getJson = vi.fn();
    }
  }
  return {
    ApiClient,
    isApiError: vi.fn().mockReturnValue(false),
  };
});

// Mock state file helpers to avoid touching the real ~/.config/bd/state.json.
vi.mock("../../src/commands/extract.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/commands/extract.js")>();
  return {
    ...actual,
    readBdState: vi.fn().mockReturnValue({}),
    writeBdState: vi.fn(),
  };
});

import { runExtractCommand, buildInlineUrl, parseInlineUrlSource, readBdState, writeBdState } from "../../src/commands/extract.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTmpDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "bd-extract-test-"));
}

function writeMd(dir: string, name: string, content: string): string {
  const p = path.join(dir, name);
  writeFileSync(p, content, "utf8");
  return p;
}

const SIMPLE_MD = `# Hello

\`\`\`mermaid
graph TD
A-->B
\`\`\`

Some text.
`;

const TWO_BLOCK_MD = `# Hello

\`\`\`mermaid
graph TD
A-->B
\`\`\`

Middle text.

\`\`\`plantuml
@startuml
A->B
@enduml
\`\`\`
`;

// A source string that exceeds the inline cap when UTF-8 encoded.
const LARGE_SOURCE = "graph TD\n" + "A-->B\n".repeat(2000); // ~12 KB, well over the cap

const LARGE_MD = `# Big

\`\`\`mermaid
${LARGE_SOURCE}
\`\`\`
`;

// ---------------------------------------------------------------------------
// buildInlineUrl + parseInlineUrlSource unit tests
// ---------------------------------------------------------------------------

describe("buildInlineUrl", () => {
  it("encodes source as base64url in the URL", () => {
    const url = buildInlineUrl("https://api.beauty-diagram.com", "graph TD\nA-->B", undefined);
    expect(url).toContain("https://api.beauty-diagram.com/v1/beautify.svg?source=");
    const match = url.match(/source=([A-Za-z0-9_-]+)/);
    expect(match).not.toBeNull();
    const decoded = Buffer.from(match![1]!, "base64url").toString("utf8");
    expect(decoded).toBe("graph TD\nA-->B");
  });

  it("appends theme query param when theme is provided", () => {
    const url = buildInlineUrl("https://api.beauty-diagram.com", "graph TD\nA-->B", "atlas");
    expect(url).toContain("&theme=atlas");
  });

  it("omits theme query param when theme is undefined", () => {
    const url = buildInlineUrl("https://api.beauty-diagram.com", "graph TD\nA-->B", undefined);
    expect(url).not.toContain("theme=");
  });

  it("is deterministic for the same source", () => {
    const a = buildInlineUrl("https://api.beauty-diagram.com", "graph TD\nA-->B", "modern");
    const b = buildInlineUrl("https://api.beauty-diagram.com", "graph TD\nA-->B", "modern");
    expect(a).toBe(b);
  });
});

describe("parseInlineUrlSource", () => {
  it("round-trips with buildInlineUrl", () => {
    const src = "graph TD\nA-->B";
    const url = buildInlineUrl("https://api.beauty-diagram.com", src, undefined);
    expect(parseInlineUrlSource(url)).toBe(src);
  });

  it("returns null for a non-beautify URL", () => {
    expect(parseInlineUrlSource("https://example.com/foo")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Inline mode — default (no --assets-dir)
// ---------------------------------------------------------------------------

describe("bd extract — inline mode (default)", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it("injects an inline embed URL after the fence (no --assets-dir)", async () => {
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const code = await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    expect(code).toBe(0);

    const result = readFileSync(mdPath, "utf8");
    expect(result).toContain("https://api.beauty-diagram.com/v1/beautify.svg?source=");
    expect(result).toContain("<!-- bd:inline-img hash=");
    expect(result).toContain("<!-- /bd:inline-img -->");
  });

  it("does NOT call /v1/export in inline mode", async () => {
    // mockPostRaw is the shared spy from the module-level ApiClient mock.
    // Inline mode must not touch it at all.
    mockPostRaw.mockClear();
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    expect(mockPostRaw).not.toHaveBeenCalled();
  });

  it("does NOT write any SVG files in inline mode", async () => {
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);

    const { readdirSync } = await import("node:fs");
    const files = readdirSync(tmp);
    const svgFiles = files.filter((f) => f.endsWith(".svg"));
    expect(svgFiles).toHaveLength(0);
  });

  it("theme is reflected in the inline URL", async () => {
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    await runExtractCommand([mdPath, "--theme", "atlas", "--base-url", "https://api.beauty-diagram.com"]);

    const result = readFileSync(mdPath, "utf8");
    expect(result).toContain("theme=atlas");
  });

  it("is idempotent — second run produces no diff", async () => {
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    const afterFirst = readFileSync(mdPath, "utf8");

    await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    const afterSecond = readFileSync(mdPath, "utf8");

    expect(afterSecond).toBe(afterFirst);
  });

  it("processes multiple blocks in a single file", async () => {
    const mdPath = writeMd(tmp, "README.md", TWO_BLOCK_MD);
    const code = await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    expect(code).toBe(0);

    const result = readFileSync(mdPath, "utf8");
    const matches = result.match(/<!-- bd:inline-img hash=/g);
    expect(matches).toHaveLength(2);
  });

  it("dry-run does not write files", async () => {
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const originalContent = SIMPLE_MD;
    await runExtractCommand([mdPath, "--dry-run", "--base-url", "https://api.beauty-diagram.com"]);

    const result = readFileSync(mdPath, "utf8");
    expect(result).toBe(originalContent);
  });
});

// ---------------------------------------------------------------------------
// Inline-mode size cap
// ---------------------------------------------------------------------------

describe("bd extract — inline-mode block size cap", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it("skips blocks over the cap and exits with code 1", async () => {
    const mdPath = writeMd(tmp, "README.md", LARGE_MD);
    const code = await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    expect(code).toBe(1);
  });

  it("does not inject a URL for the oversized block", async () => {
    const mdPath = writeMd(tmp, "README.md", LARGE_MD);
    await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);

    const result = readFileSync(mdPath, "utf8");
    expect(result).not.toContain("bd:inline-img");
    expect(result).not.toContain("/v1/beautify.svg");
  });

  it("still processes small blocks when a large block is also present", async () => {
    const mixedMd = `# Mixed

\`\`\`mermaid
graph TD
A-->B
\`\`\`

\`\`\`mermaid
${LARGE_SOURCE}
\`\`\`
`;
    const mdPath = writeMd(tmp, "README.md", mixedMd);
    const code = await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    expect(code).toBe(1); // partial failure

    const result = readFileSync(mdPath, "utf8");
    // Small block got a URL
    expect(result).toContain("bd:inline-img");
    // Large block did NOT get a URL — there should be only one marker pair
    const markers = result.match(/<!-- bd:inline-img/g);
    expect(markers).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Sidecar mode — --assets-dir preserves existing behaviour
// ---------------------------------------------------------------------------

describe("bd extract — sidecar mode (--assets-dir)", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it("calls /v1/export (sidecar) and writes an SVG file", async () => {
    // mockPostRaw is the shared spy from the module-level ApiClient mock.
    mockPostRaw.mockClear();
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const imgDir = path.join(tmp, "img");
    const code = await runExtractCommand([mdPath, "--assets-dir", imgDir]);
    expect(code).toBe(0);
    expect(mockPostRaw).toHaveBeenCalled();
  });

  it("injects a sidecar (bd:img) marker, not an inline-img marker", async () => {
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const imgDir = path.join(tmp, "img");
    await runExtractCommand([mdPath, "--assets-dir", imgDir]);

    const result = readFileSync(mdPath, "utf8");
    expect(result).toContain("<!-- bd:img hash=");
    expect(result).not.toContain("bd:inline-img");
  });
});

// ---------------------------------------------------------------------------
// Share mode — --share / --re-mint
// ---------------------------------------------------------------------------

describe("bd extract — share mode (--share)", () => {
  let tmp: string;
  let cacheTmp: string;
  let configTmp: string;
  let originalCacheEnv: string | undefined;
  let originalApiKeyEnv: string | undefined;
  let originalXdgEnv: string | undefined;

  beforeEach(() => {
    tmp = makeTmpDir();
    cacheTmp = makeTmpDir();
    configTmp = makeTmpDir();
    originalCacheEnv = process.env.BD_SHARE_CACHE_FILE;
    originalApiKeyEnv = process.env.BEAUTY_DIAGRAM_API_KEY;
    originalXdgEnv = process.env.XDG_CONFIG_HOME;
    process.env.BD_SHARE_CACHE_FILE = path.join(cacheTmp, "share-tokens.json");
    // Isolate from any ~/.config/beauty-diagram/config.json the dev machine
    // might have (which would silently leak a real API key into tests).
    process.env.XDG_CONFIG_HOME = configTmp;
    process.env.BEAUTY_DIAGRAM_API_KEY = "bd_live_test_key_abc";
    mockPostJson.mockReset();
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(cacheTmp, { recursive: true, force: true });
    rmSync(configTmp, { recursive: true, force: true });
    if (originalCacheEnv === undefined) delete process.env.BD_SHARE_CACHE_FILE;
    else process.env.BD_SHARE_CACHE_FILE = originalCacheEnv;
    if (originalApiKeyEnv === undefined) delete process.env.BEAUTY_DIAGRAM_API_KEY;
    else process.env.BEAUTY_DIAGRAM_API_KEY = originalApiKeyEnv;
    if (originalXdgEnv === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalXdgEnv;
  });

  function mockShareResponse(token: string) {
    mockPostJson.mockResolvedValueOnce({
      ok: true,
      diagramId: "diag_" + token,
      shareToken: token,
      sharePath: `/s/${token}`,
      shareUrl: `https://www.beauty-diagram.com/s/${token}`,
      title: null,
      diagramType: "flowchart",
    });
  }

  it("rejects --share without an API key", async () => {
    delete process.env.BEAUTY_DIAGRAM_API_KEY;
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const code = await runExtractCommand([mdPath, "--share"]);
    expect(code).toBe(1);
    expect(mockPostJson).not.toHaveBeenCalled();
  });

  it("rejects --share + --assets-dir as mutually exclusive", async () => {
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const code = await runExtractCommand([mdPath, "--share", "--assets-dir", "./img"]);
    expect(code).toBe(1);
    expect(mockPostJson).not.toHaveBeenCalled();
  });

  it("rejects --re-mint without --share", async () => {
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const code = await runExtractCommand([mdPath, "--re-mint"]);
    expect(code).toBe(1);
    expect(mockPostJson).not.toHaveBeenCalled();
  });

  it("mints a share token and writes a share=true marker", async () => {
    mockShareResponse("AbCdEf123456");
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const code = await runExtractCommand([mdPath, "--share"]);
    expect(code).toBe(0);
    expect(mockPostJson).toHaveBeenCalledTimes(1);

    const result = readFileSync(mdPath, "utf8");
    expect(result).toContain("<!-- bd:inline-img hash=");
    expect(result).toContain("share=true -->");
    expect(result).toContain("/v1/share/AbCdEf123456.svg");
    expect(result).not.toContain("/v1/beautify.svg");
  });

  it("is idempotent — second run with same source does not POST again", async () => {
    mockShareResponse("AbCdEf123456");
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    await runExtractCommand([mdPath, "--share"]);
    expect(mockPostJson).toHaveBeenCalledTimes(1);

    const firstResult = readFileSync(mdPath, "utf8");

    // Second run: marker is share=true with matching hash → no-op.
    await runExtractCommand([mdPath, "--share"]);
    expect(mockPostJson).toHaveBeenCalledTimes(1); // no new POST

    const secondResult = readFileSync(mdPath, "utf8");
    expect(secondResult).toBe(firstResult);
  });

  it("dedups within a single doc — two identical fences = one POST", async () => {
    const DUP_MD = `# x

\`\`\`mermaid
graph TD
A-->B
\`\`\`

\`\`\`mermaid
graph TD
A-->B
\`\`\`
`;
    mockShareResponse("DupedT0ken12");
    const mdPath = writeMd(tmp, "README.md", DUP_MD);
    const code = await runExtractCommand([mdPath, "--share"]);
    expect(code).toBe(0);
    expect(mockPostJson).toHaveBeenCalledTimes(1);

    const result = readFileSync(mdPath, "utf8");
    // Both fences embed the same share URL.
    const occurrences = (result.match(/\/v1\/share\/DupedT0ken12\.svg/g) ?? []).length;
    expect(occurrences).toBe(2);
  });

  it("--re-mint forces a fresh POST even when marker is current", async () => {
    mockShareResponse("OldToken1234");
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    await runExtractCommand([mdPath, "--share"]);
    expect(mockPostJson).toHaveBeenCalledTimes(1);

    // --re-mint: fresh token, ignore cache.
    mockShareResponse("NewToken5678");
    const code = await runExtractCommand([mdPath, "--share", "--re-mint"]);
    expect(code).toBe(0);
    expect(mockPostJson).toHaveBeenCalledTimes(2);

    const result = readFileSync(mdPath, "utf8");
    expect(result).toContain("/v1/share/NewToken5678.svg");
    expect(result).not.toContain("/v1/share/OldToken1234.svg");
  });

  it("upgrades an anonymous inline marker to a share marker", async () => {
    // Step 1: run without --share to produce anonymous markers.
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    await runExtractCommand([mdPath]);
    const anonResult = readFileSync(mdPath, "utf8");
    expect(anonResult).toContain("/v1/beautify.svg");
    expect(anonResult).not.toContain("share=true");

    // Step 2: re-run with --share → upgrade.
    mockShareResponse("UpgradedAbCd");
    const code = await runExtractCommand([mdPath, "--share"]);
    expect(code).toBe(0);
    expect(mockPostJson).toHaveBeenCalledTimes(1);

    const sharedResult = readFileSync(mdPath, "utf8");
    expect(sharedResult).toContain("share=true -->");
    expect(sharedResult).toContain("/v1/share/UpgradedAbCd.svg");
    expect(sharedResult).not.toContain("/v1/beautify.svg");
  });

  it("dry-run does not write any changes", async () => {
    mockShareResponse("DryRunT0kenZ");
    const mdPath = writeMd(tmp, "README.md", SIMPLE_MD);
    const before = readFileSync(mdPath, "utf8");
    const code = await runExtractCommand([mdPath, "--share", "--dry-run"]);
    expect(code).toBe(0);
    const after = readFileSync(mdPath, "utf8");
    expect(after).toBe(before);
  });

  it("skips empty fences without error", async () => {
    const EMPTY_FENCE_MD = `# x

\`\`\`mermaid
\`\`\`

\`\`\`mermaid
graph TD
A-->B
\`\`\`
`;
    mockShareResponse("RealT0ken1234");
    const mdPath = writeMd(tmp, "README.md", EMPTY_FENCE_MD);
    const code = await runExtractCommand([mdPath, "--share"]);
    expect(code).toBe(0);
    expect(mockPostJson).toHaveBeenCalledTimes(1);
    const result = readFileSync(mdPath, "utf8");
    expect(result).toContain("/v1/share/RealT0ken1234.svg");
  });
});

// ---------------------------------------------------------------------------
// State file helpers — unit tests
// ---------------------------------------------------------------------------

describe("readBdState / writeBdState (mocked)", () => {
  it("readBdState returns {} when the mock returns empty object", () => {
    // The module-level mock returns {} for readBdState
    const state = readBdState();
    expect(state).toEqual({});
  });

  it("writeBdState is callable without throwing", () => {
    expect(() => writeBdState({ extractInlineHintShown: true })).not.toThrow();
  });
});

describe("bd extract — bd:exclude", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  const EXCLUDED_MD = [
    "# Doc",
    "",
    "```mermaid",
    "%% bd:exclude",
    "graph TD",
    "A-->B",
    "```",
    "",
    "```mermaid",
    "graph TD",
    "C-->D",
    "```",
    "",
  ].join("\n");

  it("inline mode: skips excluded fences, injects the rest", async () => {
    const mdPath = writeMd(tmp, "README.md", EXCLUDED_MD);
    const code = await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    expect(code).toBe(0);

    const result = readFileSync(mdPath, "utf8");
    // Exactly one marker — for the non-excluded fence
    expect(result.match(/<!-- bd:inline-img/g)).toHaveLength(1);
    // The excluded fence is untouched (no marker between it and the next fence)
    expect(result).not.toMatch(/A-->B[\s\S]*?bd:inline-img[\s\S]*?C-->D/);
  });

  it("inline mode: excluded oversized block emits no size warning and exits 0", async () => {
    const big = "A --> B\n".repeat(1600); // ~12.8 KB, over the cap
    const md = "```mermaid\n%% bd:exclude\n" + big + "```\n";
    const mdPath = writeMd(tmp, "README.md", md);
    const code = await runExtractCommand([mdPath, "--base-url", "https://api.beauty-diagram.com"]);
    expect(code).toBe(0);
    const result = readFileSync(mdPath, "utf8");
    expect(result).not.toContain("bd:inline-img");
  });
});
