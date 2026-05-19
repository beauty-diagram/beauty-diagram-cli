// packages/cli/src/commands/themes.ts

import { ApiClient } from "../lib/api-client.js";
import { getStringFlag, parseArgs } from "../lib/args.js";
import { resolveConfig } from "../lib/config.js";

type Tier = "free" | "pro" | "premium";

type ThemesResponse = {
  ok: true;
  themes: Array<{
    id: string;
    name: string;
    tone: string;
    description?: string;
    tier: Tier;
  }>;
  current_actor?: {
    kind: string;
    plan: Tier;
    available_theme_ids: string[];
  };
};

export async function runThemesCommand(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  const cfg = resolveConfig(getStringFlag(parsed, "api-key"), getStringFlag(parsed, "base-url"));
  const client = new ApiClient(cfg.baseUrl, cfg.apiKey);
  const result = await client.getJson<ThemesResponse>("/v1/themes");

  process.stdout.write("Themes:\n");
  for (const t of result.themes) {
    const available =
      result.current_actor?.available_theme_ids.includes(t.id) ?? true;
    const marker = available ? " " : "✗";
    const tierLabel = t.tier === "free" ? "" : ` [${t.tier.toUpperCase()}]`;
    process.stdout.write(
      `  ${marker} ${t.id.padEnd(12)} ${t.name.padEnd(14)} ${t.tone.padEnd(10)}${tierLabel}\n`,
    );
  }

  if (result.current_actor) {
    process.stdout.write(`\nYour plan: ${result.current_actor.plan}\n`);
    process.stdout.write("(✗ = locked by your plan tier)\n");
  } else {
    process.stdout.write(
      "\n(Authenticate with `bd auth login` to see which themes your plan can use.)\n",
    );
  }

  return 0;
}
