// packages/cli/src/lib/share-cache.ts
//
// File-based share-token cache for `bd extract --share`.
//
// Each `POST /v1/share` consumes one of the API key owner's monthly share
// quota slots, but the response token is stable for as long as the
// underlying diagram row exists on the server. So we cache the
// (source, theme, format) → token mapping locally and reuse it across
// invocations of `bd extract --share` — re-running on the same markdown
// file with the same fences burns zero additional quota.
//
// Cache shape (JSON):
//
//   {
//     "<ownerTag>": {
//       "<sourceCacheKey>": { token, theme?, format, createdAt }
//     }
//   }
//
// `ownerTag` = sha256("owner:" + apiKey).slice(0, 12) so cache entries
// from different API keys never collide on the same machine. Matches
// the per-owner namespace contract used by the Obsidian / VS Code
// plugin caches (docs/architecture/share-mechanism.md §6).
//
// `sourceCacheKey` = sha256(format + "\n" + (theme ?? "") + "\n" + source).slice(0, 16).
// Same source + theme + format → same token regardless of which doc
// or which fence position it appears in.
//
// The cache file lives at:
//   - Linux / macOS: $XDG_CACHE_HOME/bd-cli/share-tokens.json (~/.cache/bd-cli/...)
//   - Windows:       %LOCALAPPDATA%\bd\cache\share-tokens.json
//
// Test override: set `BD_SHARE_CACHE_FILE` env var to point at any
// path; the cache reader / writer use it verbatim. The integration
// tests use this to isolate cache state per test.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { homedir, platform } from "node:os";

export type ShareCacheEntry = {
  token: string;
  theme?: string;
  format: string;
  createdAt: string;
};

type CacheShape = Record<string, Record<string, ShareCacheEntry>>;

function defaultCacheDir(): string {
  if (platform() === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA ?? path.join(homedir(), "AppData", "Local");
    return path.join(localAppData, "bd", "cache");
  }
  const xdg = process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache");
  return path.join(xdg, "bd-cli");
}

export function shareCacheFilePath(): string {
  const override = process.env.BD_SHARE_CACHE_FILE;
  if (override) return override;
  return path.join(defaultCacheDir(), "share-tokens.json");
}

export function ownerTag(apiKey: string): string {
  return createHash("sha256")
    .update(`owner:${apiKey}`)
    .digest("hex")
    .slice(0, 12);
}

export function sourceCacheKey(
  source: string,
  theme: string | undefined,
  format: string,
): string {
  const themeStr = theme ?? "";
  return createHash("sha256")
    .update(`${format}\n${themeStr}\n${source}`)
    .digest("hex")
    .slice(0, 16);
}

function readCacheFile(): CacheShape {
  const file = shareCacheFilePath();
  try {
    if (!existsSync(file)) return {};
    const raw = readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as CacheShape;
  } catch {
    return {};
  }
}

function writeCacheFile(cache: CacheShape): void {
  const file = shareCacheFilePath();
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(cache, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Silently ignore — fresh mint next run.
  }
}

export function getCachedShareToken(
  apiKey: string,
  source: string,
  theme: string | undefined,
  format: string,
): string | null {
  const cache = readCacheFile();
  const tag = ownerTag(apiKey);
  const key = sourceCacheKey(source, theme, format);
  const entry = cache[tag]?.[key];
  return entry?.token ?? null;
}

export function setCachedShareToken(
  apiKey: string,
  source: string,
  theme: string | undefined,
  format: string,
  token: string,
): void {
  const cache = readCacheFile();
  const tag = ownerTag(apiKey);
  const key = sourceCacheKey(source, theme, format);
  if (!cache[tag]) cache[tag] = {};
  cache[tag][key] = {
    token,
    ...(theme ? { theme } : {}),
    format,
    createdAt: new Date().toISOString(),
  };
  writeCacheFile(cache);
}

/** Build the canonical `/v1/share/<token>.svg` URL. */
export function buildShareEmbedUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/v1/share/${token}.svg`;
}

const SHARE_TOKEN_RE = /^\/v1\/share\/([A-Za-z0-9]{12})\.svg$/;

/**
 * Extract the share token from an existing /v1/share/<token>.svg URL.
 * Returns null if the URL is not a share embed URL (e.g. anonymous
 * /v1/beautify.svg from a previous non-share extract run).
 */
export function parseShareEmbedUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const m = SHARE_TOKEN_RE.exec(u.pathname);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}
