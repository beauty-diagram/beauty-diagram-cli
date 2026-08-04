// src/lib/inline-cap.ts
//
// Single source of truth for the anonymous inline-embed size cap, shared by
// `bd extract` and `bd embed-url` so the two commands can never drift apart.
//
// Mirrors MAX_INLINE_SOURCE_BYTES on the server (beauty-diagram-app
// packages/api/src/lib/server/v1/source-validation.ts). Decimal, not 10*1024:
// the server compares against 10_000, and the old 5*1024 here let sources in
// the 5001..5120 band through the client check only to be 413'd server-side.
//
// The server's own ceiling above this is Node's 16 KB `maxHeaderSize`, which
// budgets the whole request head. Past it the request dies at ingress with a
// bare 431 — no error body at all — so guarding client-side is what turns an
// unexplained broken image into an actionable message.

export const INLINE_SIZE_CAP = 10_000;

export function utf8ByteLength(source: string): number {
  return Buffer.byteLength(source, "utf8");
}

export function exceedsInlineCap(source: string): boolean {
  return utf8ByteLength(source) > INLINE_SIZE_CAP;
}

/** Human-readable KB, decimal to match the cap itself (not /1024). */
export function formatKb(bytes: number): string {
  return `${(bytes / 1000).toFixed(1)} KB`;
}

/** The cap as shown to users, e.g. "10 KB". */
export const INLINE_SIZE_CAP_LABEL = `${INLINE_SIZE_CAP / 1000} KB`;
