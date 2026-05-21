// packages/cli/src/commands/beautify.ts

import { ApiClient } from "../lib/api-client.js";
import { getStringFlag, parseArgs } from "../lib/args.js";
import { resolveConfig } from "../lib/config.js";
import {
  inferFormatFromPath,
  readSourceFromFileOrStdin,
  writeOutput,
} from "../lib/io.js";
import { parseDirectives } from "../lib/parse-directives.js";

type BeautifyResponse = {
  ok: true;
  diagramType: string;
  svg: string;
  meta: {
    theme: string;
    width: number;
    height: number;
    hasWatermark: boolean;
  };
  usage: { used: number; limit: number | null };
};

export async function runBeautifyCommand(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  const file = parsed.positional[0];
  const cfg = resolveConfig(getStringFlag(parsed, "api-key"), getStringFlag(parsed, "base-url"));
  const client = new ApiClient(cfg.baseUrl, cfg.apiKey);

  const rawSource = readSourceFromFileOrStdin(file);
  const sourceFormat = inferFormatFromPath(file, getStringFlag(parsed, "format"));
  const directives = parseDirectives(sourceFormat, rawSource);
  const source = directives.source;
  const out = getStringFlag(parsed, "out");

  // CLI flag wins, then directive, then undefined (server uses default).
  const theme = getStringFlag(parsed, "theme") ?? directives.overrides.theme;
  const bg = getStringFlag(parsed, "bg") ?? directives.overrides.bg;
  const bgQueryParam = bg === "transparent" ? "&bg=transparent" : "";
  void bgQueryParam; // bg is forwarded via request body for beautify endpoint

  const res = await client.postJson<BeautifyResponse>("/v1/beautify", {
    source,
    sourceFormat,
    ...(theme ? { theme } : {}),
    ...(bg === "transparent" ? { bg } : {}),
  });

  writeOutput(res.svg, out);

  if (!cfg.apiKey) {
    process.stderr.write(
      "✓ rendered (anonymous demo: watermarked, IP rate-limited). Run `bd auth login` for full output.\n",
    );
  } else if (res.meta.hasWatermark) {
    process.stderr.write(
      `✓ rendered (${res.diagramType}, ${res.meta.theme}) — free plan watermark applied. Upgrade to remove.\n`,
    );
  } else {
    process.stderr.write(`✓ rendered (${res.diagramType}, ${res.meta.theme})\n`);
  }
  return 0;
}
