// src/commands/embed-url.ts
//
// `bd embed-url <file>` — print embed URLs for a diagram source.
//
// Default: prints the inline (anonymous, watermarked) URL plus a hint pointing
// users at `bd share` if they want clean output.
// With --share: runs the share flow first and prints only the share URL.

import {
  INLINE_SIZE_CAP,
  INLINE_SIZE_CAP_LABEL,
  formatKb,
  utf8ByteLength,
} from "../lib/inline-cap.js";

export interface EmbedUrlOptions {
  file: string;
  sourceText: string;
  theme: string | undefined;
  share: boolean;
  apiBaseUrl: string;
  runShare: (input: { file: string; sourceText: string }) => Promise<{ shareToken: string }>;
  log: (line: string) => void;
}

const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

// Inline mode carries the source in the URL, so it inherits the server's
// anonymous size cap. Without this guard the command happily printed a URL for
// any size — the user only found out it was broken after pasting it somewhere.
// Share mode has no such limit: the source travels in a POST body.
function assertFitsInlineCap(sourceText: string): void {
  const bytes = utf8ByteLength(sourceText);
  if (bytes <= INLINE_SIZE_CAP) return;
  throw new Error(
    `Source is ${formatKb(bytes)}, which exceeds the ${INLINE_SIZE_CAP_LABEL} inline embed limit.\n` +
      `  Inline mode puts the source in the URL, so an over-cap link fails to load rather than rendering.\n` +
      `  Re-run with --share to upload it and get a saved embed URL with no size limit.`,
  );
}

export async function runEmbedUrl(opts: EmbedUrlOptions): Promise<void> {
  if (opts.share) {
    const result = await opts.runShare({ file: opts.file, sourceText: opts.sourceText });
    if (!SHARE_TOKEN_PATTERN.test(result.shareToken)) {
      throw new Error(`Invalid share token format: ${JSON.stringify(result.shareToken)}`);
    }
    opts.log(`${opts.apiBaseUrl}/v1/share/${result.shareToken}.svg`);
    return;
  }

  assertFitsInlineCap(opts.sourceText);

  const encoded = Buffer.from(opts.sourceText, "utf8").toString("base64url");
  const themeQuery = opts.theme ? `&theme=${encodeURIComponent(opts.theme)}` : "";
  const inlineUrl = `${opts.apiBaseUrl}/v1/beautify.svg?source=${encoded}${themeQuery}`;

  opts.log("Inline embed (anonymous, watermarked):");
  opts.log(`  ${inlineUrl}`);
  opts.log("");
  opts.log("Saved share embed (clean output if you have Pro):");
  opts.log("  Run `bd share <file>` first, then use:");
  opts.log(`  ${opts.apiBaseUrl}/v1/share/<id>.svg`);
}
