// packages/cli/src/commands/extract.ts
//
// `bd extract <markdown-files...>` — find Mermaid/PlantUML fenced blocks in
// each Markdown file and either:
//
//   inline mode (default, no --assets-dir, no --share): inject a
//   /v1/beautify.svg embed URL directly after each fence — no API calls,
//   no files written, no quota. Anonymous endpoint → watermarked output.
//
//   share mode (--share, no --assets-dir): mint a per-source share token
//   via POST /v1/share and inject a /v1/share/<token>.svg embed URL.
//   Owner-attributed render → no watermark for pro/premium. Tokens are
//   cached per (apiKey, source, theme, format) so re-running burns zero
//   additional quota. Default behavior on re-run is to KEEP existing
//   share URLs (so they survive multi-contributor commits); pass
//   --re-mint to force every fence through a fresh POST /v1/share.
//
//   sidecar mode (--assets-dir <path>): render each block to a local SVG via
//   /v1/export and inject a relative image reference. Plan-aware (pro/premium
//   get watermark-free SVG). Existing behaviour before 1.4.0.
//
// Idempotency:
//   inline: URL encodes the source deterministically; re-running with unchanged
//   source produces identical URL → no diff. When source changes the old URL is
//   replaced.
//
//   share: marker carries `share=true` + a content hash. Re-running with the
//   same source and an existing share=true marker is a no-op. Source change
//   re-mints (consumes one share quota).
//
//   sidecar: 8-char content hash in filename and marker; skip when both the
//   file on disk and the marker are current.
//
// Inline size cap: blocks whose UTF-8 byte length exceeds 5 120 bytes are
// skipped in inline mode (URL length limits). Share mode has NO size cap
// — the source goes in a POST body, not the URL.

import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { homedir, platform } from "node:os";
import { ApiClient, isApiError } from "../lib/api-client.js";
import { getBoolFlag, getStringFlag, parseArgs } from "../lib/args.js";
import { resolveConfig } from "../lib/config.js";
import { pMap } from "../lib/concurrency.js";
import { exportOne } from "../lib/exporter.js";
import { assertWithinRoot, writeFileAtomic } from "../lib/io.js";
import {
  applyImageMarkers,
  computeBlockHash,
  parseDiagramBlocks,
  type DiagramBlock,
  type RenderedImage,
} from "../lib/markdown.js";
import { isExcluded, parseDirectives } from "../lib/parse-directives.js";
import { requestShare } from "./share.js";
import {
  buildShareEmbedUrl,
  getCachedShareToken,
  parseShareEmbedUrl,
  setCachedShareToken,
} from "../lib/share-cache.js";
import {
  INLINE_SIZE_CAP,
  INLINE_SIZE_CAP_LABEL,
  formatKb,
} from "../lib/inline-cap.js";

const DEFAULT_CONCURRENCY = 4;


// ---------------------------------------------------------------------------
// State file — tracks one-time hints shown to the user.
// ---------------------------------------------------------------------------

function bdStateDir(): string {
  if (platform() === "win32") {
    const appdata = process.env.APPDATA ?? path.join(homedir(), "AppData", "Roaming");
    return path.join(appdata, "bd");
  }
  const xdg = process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config");
  return path.join(xdg, "bd");
}

export function bdStateFilePath(): string {
  return path.join(bdStateDir(), "state.json");
}

export type BdState = {
  extractInlineHintShown?: boolean;
};

export function readBdState(): BdState {
  const file = bdStateFilePath();
  try {
    if (!existsSync(file)) return {};
    const raw = readFileSync(file, "utf8");
    return JSON.parse(raw) as BdState;
  } catch {
    return {};
  }
}

export function writeBdState(state: BdState): void {
  try {
    const dir = bdStateDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(bdStateFilePath(), JSON.stringify(state, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Silently ignore — hint will just show again next time.
  }
}

// ---------------------------------------------------------------------------
// Inline embed URL helpers
// ---------------------------------------------------------------------------

export function buildInlineUrl(
  baseUrl: string,
  source: string,
  theme: string | undefined,
  bg?: string | undefined,
): string {
  const encoded = Buffer.from(source, "utf8").toString("base64url");
  const themeQuery = theme ? `&theme=${encodeURIComponent(theme)}` : "";
  const bgQuery = bg ? `&bg=${encodeURIComponent(bg)}` : "";
  return `${baseUrl}/v1/beautify.svg?source=${encoded}${themeQuery}${bgQuery}`;
}

/**
 * Parse the `source` query param from an existing inline embed URL, decode it,
 * and return the source string. Returns null when the URL is not a beautify.svg
 * inline URL or the param is missing/malformed.
 */
export function parseInlineUrlSource(url: string): string | null {
  try {
    const u = new URL(url);
    const src = u.searchParams.get("source");
    if (!src) return null;
    return Buffer.from(src, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Inline marker helpers — the bd:inline-img marker pair for inline mode.
//
// Marker format (anonymous inline embed, default):
//   <!-- bd:inline-img hash=<8-hex> -->
//   ![alt](https://api.beauty-diagram.com/v1/beautify.svg?source=...)
//   <!-- /bd:inline-img -->
//
// Marker format (share-mode embed, --share):
//   <!-- bd:inline-img hash=<8-hex> share=true -->
//   ![alt](https://api.beauty-diagram.com/v1/share/<12-base62>.svg)
//   <!-- /bd:inline-img -->
//
// The `share=true` attribute lets the next run distinguish a share-mode
// marker from an anonymous one without parsing the URL itself.
// ---------------------------------------------------------------------------

const INLINE_MARKER_RE_INNER = /^(\s*\n)?<!-- bd:inline-img hash=([0-9a-f]+)(\s+share=true)? -->\n!\[.*?\]\(([^)]+)\)\n<!-- \/bd:inline-img -->\n?/;

function renderInlineMarker(
  hash: string,
  url: string,
  alt: string,
  isShare = false,
): string {
  const safeAlt = alt.replace(/[\[\]]/g, "");
  const shareAttr = isShare ? " share=true" : "";
  return `\n<!-- bd:inline-img hash=${hash}${shareAttr} -->\n![${safeAlt}](${url})\n<!-- /bd:inline-img -->\n`;
}

function findExistingInlineMarker(
  text: string,
  fromOffset: number,
): { start: number; end: number; hash: string; url: string; isShare: boolean } | null {
  const tail = text.slice(fromOffset);
  const m = INLINE_MARKER_RE_INNER.exec(tail);
  if (!m) return null;
  return {
    start: fromOffset,
    end: fromOffset + m[0].length,
    hash: m[2]!,
    url: m[4]!,
    isShare: !!m[3],
  };
}

// ---------------------------------------------------------------------------
// Sidecar helpers (unchanged from pre-1.4.0)
// ---------------------------------------------------------------------------

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "diagram";
}

function altFromBlock(block: DiagramBlock, index: number): string {
  const titleMatch = /^\s*(?:title|%%\s*title:?)\s+([^\n]+)/im.exec(block.source);
  if (titleMatch) return titleMatch[1]!.trim().slice(0, 80);
  return `Diagram ${index + 1}`;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) return null;
  return n;
}

function toPosix(p: string): string {
  return p.split(path.sep).join(path.posix.sep);
}

function ensureRelativePrefix(rel: string): string {
  if (rel.startsWith(".") || rel.startsWith("/")) return rel;
  return `./${rel}`;
}

function hasMarkerAfter(text: string, fromOffset: number, expectedHash: string): boolean {
  const tail = text.slice(fromOffset);
  const m = /^(\s*\n)?<!-- bd:img hash=([0-9a-f]+) -->/.exec(tail);
  return !!m && m[2] === expectedHash;
}

function canContain(targetAbs: string, rootAbs: string): boolean {
  try { assertWithinRoot(targetAbs, rootAbs); return true; } catch { return false; }
}

function removeOrphanAssets(
  assetsAbs: string,
  docSlug: string,
  keepFilenames: string[],
  dryRun: boolean,
): number {
  if (!existsSync(assetsAbs)) return 0;
  const keep = new Set(keepFilenames);
  let removed = 0;
  for (const name of readdirSync(assetsAbs)) {
    if (!name.startsWith(`${docSlug}-`)) continue;
    if (!name.endsWith(".svg")) continue;
    if (keep.has(name)) continue;
    if (!dryRun) {
      try { unlinkSync(path.join(assetsAbs, name)); } catch { continue; }
    }
    removed += 1;
  }
  return removed;
}

// ---------------------------------------------------------------------------
// ProcessedDoc type
// ---------------------------------------------------------------------------

type ProcessedDoc = {
  file: string;
  rendered: number;
  skipped: number;
  cleaned: number;
};

// ---------------------------------------------------------------------------
// Inline mode processing for a single document
// ---------------------------------------------------------------------------

async function processInlineDoc(
  mdPath: string,
  original: string,
  baseUrl: string,
  theme: string | undefined,
  dryRun: boolean,
): Promise<{ doc: ProcessedDoc; exitCode: number }> {
  const blocks = parseDiagramBlocks(original);
  if (blocks.length === 0) {
    process.stderr.write(`${mdPath}: no diagram blocks found, skipping.\n`);
    return { doc: { file: mdPath, rendered: 0, skipped: 0, cleaned: 0 }, exitCode: 0 };
  }

  let docExitCode = 0;
  let rendered = 0;
  let skipped = 0;

  // We work on a mutable copy of the document text, walking from the END to
  // avoid offset drift from insertions made earlier in the document.
  let out = original;
  const blockCount = blocks.length;

  // Build the plan: index → action
  type BlockAction =
    | { kind: "skip-size"; byteLen: number; lineNum: number }
    | { kind: "inject"; hash: string; url: string; alt: string }
    | { kind: "no-change" };

  const plan: BlockAction[] = [];

  // We parse from the ORIGINAL text to get accurate line numbers for warnings,
  // then work backwards through the out string to apply mutations.
  const originalLines = original.split("\n");

  for (let i = 0; i < blockCount; i++) {
    const block = blocks[i]!;
    const blockDirectives = parseDirectives(block.language, block.source);

    // `bd:exclude` — the block opted out of Beauty Diagram. Leave the fence
    // alone (no embed, no size warning). Checked before the size cap so an
    // excluded oversized block doesn't emit a spurious warning + exit 1.
    if (isExcluded(blockDirectives.overrides)) {
      plan.push({ kind: "no-change" });
      skipped++;
      continue;
    }

    const byteLen = Buffer.byteLength(block.source, "utf8");

    if (byteLen > INLINE_SIZE_CAP) {
      // Find approximate 1-based line number from start offset.
      const lineNum = original.slice(0, block.start).split("\n").length;
      plan.push({ kind: "skip-size", byteLen, lineNum });
      docExitCode = 1;
      continue;
    }

    const blockSource = blockDirectives.source;
    const blockTheme = theme ?? blockDirectives.overrides.theme;
    const blockBg = blockDirectives.overrides.bg;
    const hash = computeBlockHash(block);
    const url = buildInlineUrl(baseUrl, blockSource, blockTheme, blockBg);
    const alt = altFromBlock(block, i);

    // Check if an up-to-date marker already exists (idempotency).
    const existingMarker = findExistingInlineMarker(original, block.end);
    if (existingMarker && existingMarker.hash === hash) {
      plan.push({ kind: "no-change" });
      skipped++;
      continue;
    }

    plan.push({ kind: "inject", hash, url, alt });
    rendered++;
  }

  // Print size-cap warnings (can do this before mutations).
  for (let i = 0; i < blockCount; i++) {
    const action = plan[i]!;
    if (action.kind === "skip-size") {
      const kb = formatKb(action.byteLen);
      process.stderr.write(
        `[bd extract] Block at ${mdPath}:${action.lineNum} (${kb}) exceeds the ${INLINE_SIZE_CAP_LABEL} inline embed limit.\n` +
        `  Skipped — to render this block:\n` +
        `    1. Use --assets-dir ./img to write local SVG instead, OR\n` +
        `    2. Manually save with \`bd share\` and reference the URL.\n`,
      );
    }
  }

  if (!dryRun) {
    // Apply from END to START to avoid offset drift.
    // Re-parse on updated text to get current offsets for each mutation step.
    for (let i = blockCount - 1; i >= 0; i--) {
      const action = plan[i]!;
      if (action.kind !== "inject") continue;

      // Re-parse to get current offsets after earlier (later-in-doc) mutations.
      const currentBlocks = parseDiagramBlocks(out);
      if (i >= currentBlocks.length) continue;
      const currentBlock = currentBlocks[i]!;
      const after = currentBlock.end;

      const existing = findExistingInlineMarker(out, after);
      const inject = renderInlineMarker(action.hash, action.url, action.alt);

      if (existing) {
        out = out.slice(0, existing.start) + inject + out.slice(existing.end);
      } else {
        out = out.slice(0, after) + inject + out.slice(after);
      }
    }

    if (out !== original) {
      writeFileAtomic(mdPath, out);
      process.stderr.write(`${mdPath}: updated.\n`);
    } else {
      process.stderr.write(`${mdPath}: unchanged.\n`);
    }
  } else {
    process.stderr.write(`${mdPath}: dry-run, no files written.\n`);
  }

  return {
    doc: { file: mdPath, rendered, skipped, cleaned: 0 },
    exitCode: docExitCode,
  };
}

// ---------------------------------------------------------------------------
// Sidecar mode processing for a single document (existing behaviour)
// ---------------------------------------------------------------------------

async function processSidecarDoc(
  mdPath: string,
  original: string,
  client: ApiClient,
  assetsDir: string,
  theme: string | undefined,
  dryRun: boolean,
  cleanOrphans: boolean,
  concurrency: number,
): Promise<{ doc: ProcessedDoc; exitCode: number }> {
  const blocks = parseDiagramBlocks(original);
  if (blocks.length === 0) {
    process.stderr.write(`${mdPath}: no diagram blocks found, skipping.\n`);
    return { doc: { file: mdPath, rendered: 0, skipped: 0, cleaned: 0 }, exitCode: 0 };
  }

  const docSlug = slugify(path.basename(mdPath, path.extname(mdPath)));
  const mdDir = path.dirname(path.resolve(mdPath));
  const assetsAbs = path.resolve(mdDir, assetsDir);

  const cwd = process.cwd();
  let assetsContained = false;
  try { assertWithinRoot(assetsAbs, mdDir); assetsContained = true; } catch { /* try cwd */ }
  if (!assetsContained) {
    try { assertWithinRoot(assetsAbs, cwd); assetsContained = true; } catch { /* fall through */ }
  }
  if (!assetsContained) {
    process.stderr.write(
      `error: --assets-dir resolves outside the markdown file's directory and the cwd: ${assetsAbs}\n`,
    );
    return { doc: { file: mdPath, rendered: 0, skipped: 0, cleaned: 0 }, exitCode: 1 };
  }

  const blockPlan = blocks.map((block, index) => {
    const hash = computeBlockHash(block);
    const filename = `${docSlug}-${hash}.svg`;
    const imageRel = path.posix.join(
      toPosix(path.relative(mdDir, assetsAbs)) || ".",
      filename,
    );
    const imageAbs = path.join(assetsAbs, filename);
    const alt = altFromBlock(block, index);
    const upToDate = existsSync(imageAbs)
      && hasMarkerAfter(original, block.end, hash);
    // `bd:exclude` — no asset rendered, no marker injected; the block's
    // stale asset (if any) is treated as an orphan by --clean.
    const excluded = isExcluded(parseDirectives(block.language, block.source).overrides);
    return { block, hash, filename, imageRel, imageAbs, alt, upToDate, excluded };
  });

  const toRender = blockPlan.filter((p) => !p.upToDate && !p.excluded);
  process.stderr.write(
    `${mdPath}: ${blocks.length} block(s), ${toRender.length} to render, ${blockPlan.length - toRender.length} cached.\n`,
  );

  const newlyWritten: string[] = [];
  let renderError: Error | null = null;
  const renderResults = await pMap(
    toRender,
    async (item) => {
      const blockDirectives = parseDirectives(item.block.language, item.block.source);
      const blockSource = blockDirectives.source;
      const blockTheme = theme ?? blockDirectives.overrides.theme;
      const blockBg = blockDirectives.overrides.bg;
      const result = await exportOne(client, {
        source: blockSource,
        sourceFormat: item.block.language,
        format: "svg",
        ...(blockTheme ? { theme: blockTheme } : {}),
        ...(blockBg ? { bg: blockBg } : {}),
      });
      if (!dryRun) {
        mkdirSync(assetsAbs, { recursive: true });
        writeFileAtomic(item.imageAbs, result.text!);
        newlyWritten.push(item.imageAbs);
      }
      return item;
    },
    { concurrency, continueOnError: false },
  ).catch((err: Error) => {
    renderError = err;
    return [];
  });

  if (renderError) {
    for (const p of newlyWritten) {
      try { unlinkSync(p); } catch { /* swallow */ }
    }
    process.stderr.write(`${mdPath}: ${(renderError as Error).message}\n`);
    return { doc: { file: mdPath, rendered: 0, skipped: 0, cleaned: 0 }, exitCode: 1 };
  }
  void renderResults;

  // Excluded blocks become positional holes (null) so later renders stay
  // aligned with their blocks in applyImageMarkers's index pairing.
  const renders: (RenderedImage | null)[] = blockPlan.map((p) =>
    p.excluded
      ? null
      : {
          block: p.block,
          hash: p.hash,
          imagePath: ensureRelativePrefix(p.imageRel),
          alt: p.alt,
        },
  );

  const updated = applyImageMarkers(original, renders);

  let cleaned = 0;
  if (cleanOrphans) {
    const cleanAllowed =
      canContain(assetsAbs, mdDir) || canContain(assetsAbs, cwd);
    if (!cleanAllowed) {
      process.stderr.write(
        `error: --clean refused: assets dir is outside allowed roots: ${assetsAbs}\n`,
      );
      return { doc: { file: mdPath, rendered: 0, skipped: 0, cleaned: 0 }, exitCode: 1 };
    }
    cleaned = removeOrphanAssets(
      assetsAbs,
      docSlug,
      blockPlan.filter((p) => !p.excluded).map((p) => p.filename),
      dryRun,
    );
  }

  if (dryRun) {
    process.stderr.write(`${mdPath}: dry-run, no files written.\n`);
  } else if (updated !== original) {
    writeFileAtomic(mdPath, updated);
    process.stderr.write(`${mdPath}: updated.\n`);
  } else {
    process.stderr.write(`${mdPath}: unchanged.\n`);
  }

  return {
    doc: { file: mdPath, rendered: toRender.length, skipped: blockPlan.length - toRender.length, cleaned },
    exitCode: 0,
  };
}

// ---------------------------------------------------------------------------
// Share-mode processing for a single document
//
// Walks each fence, decides whether to keep an existing share marker, reuse
// a cached token, or mint a fresh share via POST /v1/share. Mints execute
// in parallel (concurrency cap) with in-flight deduplication so multiple
// identical fences in the same doc never burn more than one quota slot.
// ---------------------------------------------------------------------------

type ShareCtx = {
  client: ApiClient;
  apiKey: string;
  reMint: boolean;
  concurrency: number;
};

async function processShareDoc(
  mdPath: string,
  original: string,
  baseUrl: string,
  theme: string | undefined,
  dryRun: boolean,
  shareCtx: ShareCtx,
): Promise<{ doc: ProcessedDoc; exitCode: number }> {
  const blocks = parseDiagramBlocks(original);
  if (blocks.length === 0) {
    process.stderr.write(`${mdPath}: no diagram blocks found, skipping.\n`);
    return { doc: { file: mdPath, rendered: 0, skipped: 0, cleaned: 0 }, exitCode: 0 };
  }

  let docExitCode = 0;
  let rendered = 0;
  let skipped = 0;

  type ShareAction =
    | { kind: "no-change" }
    | { kind: "skip-empty"; lineNum: number }
    | { kind: "skip-error"; lineNum: number; message: string }
    | {
        kind: "inject";
        hash: string;
        url: string;
        alt: string;
      }
    | {
        kind: "mint";
        hash: string;
        alt: string;
        source: string;
        format: "mermaid" | "plantuml";
        themeOverride: string | undefined;
      };

  const plan: ShareAction[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    const blockDirectives = parseDirectives(block.language, block.source);
    const blockSource = blockDirectives.source.trim();
    const blockTheme = theme ?? blockDirectives.overrides.theme;
    const hash = computeBlockHash(block);
    const alt = altFromBlock(block, i);

    // `bd:exclude` — the block opted out of Beauty Diagram. No share token
    // minted, no embed injected; the fence stays as-is.
    if (isExcluded(blockDirectives.overrides)) {
      plan.push({ kind: "no-change" });
      continue;
    }

    // Skip empty source (matches Obsidian/VS Code plugin behavior).
    if (!blockSource) {
      const lineNum = original.slice(0, block.start).split("\n").length;
      plan.push({ kind: "skip-empty", lineNum });
      continue;
    }

    // Check existing marker: only keep when it's share=true AND hash matches
    // AND not in --re-mint mode. Anonymous markers always get upgraded.
    const existing = findExistingInlineMarker(original, block.end);
    if (
      existing
      && existing.isShare
      && existing.hash === hash
      && !shareCtx.reMint
      && parseShareEmbedUrl(existing.url) !== null
    ) {
      plan.push({ kind: "no-change" });
      skipped++;
      continue;
    }

    plan.push({
      kind: "mint",
      hash,
      alt,
      source: blockSource,
      format: block.language,
      themeOverride: blockTheme,
    });
  }

  // Print empty-source warnings up front.
  for (const action of plan) {
    if (action.kind === "skip-empty") {
      process.stderr.write(
        `[bd extract] ${mdPath}:${action.lineNum}: empty fence, skipping.\n`,
      );
    }
  }

  // ---- Phase 2: execute mints in parallel with in-flight dedup ----
  // Multiple identical (source, theme, format) blocks share a single
  // POST /v1/share → at most one quota burn per unique fence per doc.
  const mintIndices: number[] = plan
    .map((a, i) => (a.kind === "mint" ? i : -1))
    .filter((i) => i >= 0);

  if (mintIndices.length > 0) {
    const inFlight = new Map<string, Promise<string | null>>();

    const mintToken = async (
      source: string,
      themeOverride: string | undefined,
      format: "mermaid" | "plantuml",
    ): Promise<string | null> => {
      const key = `${format}\n${themeOverride ?? ""}\n${source}`;
      const existingPromise = inFlight.get(key);
      if (existingPromise) return existingPromise;

      const promise = (async () => {
        // Local cache first — no API call when we've already minted this
        // (apiKey, source, theme, format) tuple in a previous invocation.
        // --re-mint skips the cache lookup; in-flight dedup still applies
        // so multiple identical fences in one --re-mint run share a single
        // fresh token (just one new POST, not N).
        if (!shareCtx.reMint) {
          const cached = getCachedShareToken(
            shareCtx.apiKey,
            source,
            themeOverride,
            format,
          );
          if (cached) return cached;
        }

        try {
          const res = await requestShare({
            client: shareCtx.client,
            sourceText: source,
            sourceFormat: format,
            theme: themeOverride,
          });
          setCachedShareToken(
            shareCtx.apiKey,
            source,
            themeOverride,
            format,
            res.shareToken,
          );
          return res.shareToken;
        } catch (err) {
          // Plan-gating / quota errors surface here. We propagate via null
          // and let the caller convert to a skip-error.
          if (isApiError(err)) {
            throw err;
          }
          throw err;
        }
      })();

      inFlight.set(key, promise);
      return promise;
    };

    await pMap(
      mintIndices,
      async (i) => {
        const action = plan[i]!;
        if (action.kind !== "mint") return;
        const block = blocks[i]!;
        try {
          const token = await mintToken(
            action.source,
            action.themeOverride,
            action.format,
          );
          if (!token) {
            const lineNum = original.slice(0, block.start).split("\n").length;
            plan[i] = {
              kind: "skip-error",
              lineNum,
              message: "share endpoint returned no token",
            };
            docExitCode = 1;
            return;
          }
          plan[i] = {
            kind: "inject",
            hash: action.hash,
            url: buildShareEmbedUrl(baseUrl, token),
            alt: action.alt,
          };
          rendered++;
        } catch (err) {
          const lineNum = original.slice(0, block.start).split("\n").length;
          let message = (err as Error).message;
          if (isApiError(err)) {
            const apiErr = (err as Error & { apiError: { code: string; message: string } }).apiError;
            message = `${apiErr.code}: ${apiErr.message}`;
          }
          plan[i] = { kind: "skip-error", lineNum, message };
          docExitCode = 1;
        }
      },
      { concurrency: shareCtx.concurrency, continueOnError: true },
    );
  }

  // Print mint errors (after parallel work settles).
  for (const action of plan) {
    if (action.kind === "skip-error") {
      process.stderr.write(
        `[bd extract --share] ${mdPath}:${action.lineNum}: ${action.message}\n`,
      );
    }
  }

  // ---- Phase 3: apply mutations end-to-start so offsets don't drift ----
  if (!dryRun) {
    let out = original;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const action = plan[i]!;
      if (action.kind !== "inject") continue;

      const currentBlocks = parseDiagramBlocks(out);
      if (i >= currentBlocks.length) continue;
      const currentBlock = currentBlocks[i]!;
      const after = currentBlock.end;

      const existing = findExistingInlineMarker(out, after);
      const inject = renderInlineMarker(action.hash, action.url, action.alt, true);

      if (existing) {
        out = out.slice(0, existing.start) + inject + out.slice(existing.end);
      } else {
        out = out.slice(0, after) + inject + out.slice(after);
      }
    }

    if (out !== original) {
      writeFileAtomic(mdPath, out);
      process.stderr.write(`${mdPath}: updated.\n`);
    } else {
      process.stderr.write(`${mdPath}: unchanged.\n`);
    }
  } else {
    process.stderr.write(`${mdPath}: dry-run, no files written.\n`);
  }

  return {
    doc: { file: mdPath, rendered, skipped, cleaned: 0 },
    exitCode: docExitCode,
  };
}

// ---------------------------------------------------------------------------
// Main command entrypoint
// ---------------------------------------------------------------------------

export async function runExtractCommand(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.positional.length === 0) {
    process.stderr.write("error: bd extract requires at least one Markdown file. See `bd help`.\n");
    return 2;
  }

  const cfg = resolveConfig(getStringFlag(parsed, "api-key"), getStringFlag(parsed, "base-url"));
  const theme = getStringFlag(parsed, "theme");
  const rawAssetsDir = getStringFlag(parsed, "assets-dir");
  const dryRun = getBoolFlag(parsed, "dry-run");
  const cleanOrphans = getBoolFlag(parsed, "clean");
  const shareMode = getBoolFlag(parsed, "share");
  const reMint = getBoolFlag(parsed, "re-mint");
  const concurrency = parsePositiveInt(getStringFlag(parsed, "concurrency"), DEFAULT_CONCURRENCY);
  if (concurrency === null) {
    process.stderr.write("error: --concurrency must be a positive integer.\n");
    return 1;
  }

  // Mode dispatch: --share trumps --assets-dir for the inline-share path.
  // (Sidecar already supports watermark-free output via /v1/export with an
  // API key; --share is for the inline embed flow.)
  if (shareMode && rawAssetsDir !== undefined) {
    process.stderr.write(
      "error: --share and --assets-dir are mutually exclusive.\n" +
      "  --share embeds /v1/share/<token>.svg URLs inline (no local files).\n" +
      "  --assets-dir writes /v1/export SVG files locally (already watermark-free for pro/premium).\n",
    );
    return 1;
  }
  if (reMint && !shareMode) {
    process.stderr.write(
      "error: --re-mint requires --share.\n",
    );
    return 1;
  }
  if (shareMode && !cfg.apiKey) {
    const signUpUrl = new URL("/auth/signup", cfg.baseUrl).toString();
    process.stderr.write(
      "error: `bd extract --share` requires an API key. Run `bd auth login` first.\n",
    );
    process.stderr.write(`  Sign up: ${signUpUrl}\n`);
    return 1;
  }

  const mode: "inline" | "share" | "sidecar" = shareMode
    ? "share"
    : rawAssetsDir !== undefined
      ? "sidecar"
      : "inline";
  const assetsDir = rawAssetsDir ?? "assets"; // only used in sidecar mode

  const client = mode === "sidecar" || mode === "share"
    ? new ApiClient(cfg.baseUrl, cfg.apiKey)
    : null;

  const docs: ProcessedDoc[] = [];
  let exitCode = 0;
  let anyInlineSuccess = false;

  for (const mdPath of parsed.positional) {
    let original: string;
    try {
      original = readFileSync(mdPath, "utf8");
    } catch (err) {
      process.stderr.write(`error: cannot read ${mdPath}: ${(err as Error).message}\n`);
      exitCode = 1;
      continue;
    }

    if (mode === "inline") {
      const { doc, exitCode: docExit } = await processInlineDoc(
        mdPath,
        original,
        cfg.baseUrl,
        theme,
        dryRun,
      );
      docs.push(doc);
      if (docExit !== 0) exitCode = docExit;
      else anyInlineSuccess = true;
    } else if (mode === "share") {
      const { doc, exitCode: docExit } = await processShareDoc(
        mdPath,
        original,
        cfg.baseUrl,
        theme,
        dryRun,
        {
          client: client!,
          apiKey: cfg.apiKey!,
          reMint,
          concurrency,
        },
      );
      docs.push(doc);
      if (docExit !== 0) exitCode = docExit;
    } else {
      const { doc, exitCode: docExit } = await processSidecarDoc(
        mdPath,
        original,
        client!,
        assetsDir,
        theme,
        dryRun,
        cleanOrphans,
        concurrency,
      );
      docs.push(doc);
      if (docExit !== 0) exitCode = docExit;
    }
  }

  const totalRendered = docs.reduce((s, d) => s + d.rendered, 0);
  const totalSkipped = docs.reduce((s, d) => s + d.skipped, 0);
  const totalCleaned = docs.reduce((s, d) => s + d.cleaned, 0);
  const modeLabel = mode;
  process.stderr.write(
    `\nbd extract (${modeLabel}): ${docs.length} doc(s), ${totalRendered} rendered, ${totalSkipped} cached${mode === "sidecar" && cleanOrphans ? `, ${totalCleaned} cleaned` : ""}.\n`,
  );

  // First-run hint: show once after a successful inline run.
  if (mode === "inline" && anyInlineSuccess && exitCode === 0) {
    const state = readBdState();
    if (!state.extractInlineHintShown) {
      process.stderr.write(
        "\n💡 New default: bd extract now produces inline embed URLs (anonymous, watermarked).\n" +
        "   For Pro/Premium plans wanting watermark-free output, use:\n" +
        "     bd extract <file> --assets-dir ./img\n" +
        "   to render local SVG files instead.\n" +
        "   (This message will not be shown again.)\n",
      );
      writeBdState({ ...state, extractInlineHintShown: true });
    }
  }

  return exitCode;
}
