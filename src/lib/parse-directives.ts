// packages/cli/src/lib/parse-directives.ts
//
// Parses `bd:KEY=VALUE` directives from the leading lines of a diagram source.
//
// Mermaid:  `%% bd:KEY=VALUE`
// PlantUML: `' bd:KEY=VALUE`
//
// Multiple directives, one per line, at the start of the file.
// Blank lines between directives are tolerated.
// The first non-directive, non-blank line ends the directive block.
// Matched directive lines (and any interleaved blank lines) are stripped
// before the source is passed on.
//
// Supported keys: `theme`, `bg`.
// Unknown keys: parsed but no-op (forward-compat).

export type SourceFormat = "mermaid" | "plantuml";

export interface ParsedDirectives {
  /** Key-value pairs extracted from source. Known keys: theme, bg. Unknown keys forwarded. */
  overrides: Record<string, string>;
  /** Source with directive lines (and interleaved blank lines) stripped. */
  source: string;
}

const MARKERS: Record<SourceFormat, string> = {
  mermaid: "%%",
  plantuml: "'",
};

// Escapes special regex chars — only `%` and `'` need escaping here, but be
// precise so the pattern stays tight.
function escapeMarker(marker: string): string {
  return marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseDirectives(sourceFormat: SourceFormat, source: string): ParsedDirectives {
  const marker = MARKERS[sourceFormat];
  const escaped = escapeMarker(marker);
  // Directive pattern: optional leading whitespace, then the marker, optional
  // whitespace, then `bd:KEY[=VALUE]`, optional trailing whitespace.
  // KEY: word chars; VALUE: word chars and hyphens. The value is optional —
  // bare boolean directives like `%% bd:exclude` parse with value "true".
  const pattern = new RegExp(`^\\s*${escaped}\\s+bd:(\\w+)(?:=([\\w-]+))?\\s*$`);

  const lines = source.split("\n");
  const overrides: Record<string, string> = {};
  let bodyStart = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (trimmed === "") {
      // Blank line inside the directive block — skip over it and continue.
      continue;
    }
    const m = lines[i]!.match(pattern);
    if (!m) {
      bodyStart = i;
      break;
    }
    // Valueless form (`bd:exclude`) parses as boolean true.
    overrides[m[1]!.toLowerCase()] = m[2] ?? "true";
    bodyStart = i + 1;
  }

  return { overrides, source: lines.slice(bodyStart).join("\n") };
}

/** Whether the block opted out of Beauty Diagram rendering entirely
 *  (`bd:exclude` / `bd:exclude=true`). Excluded blocks are skipped by
 *  `bd extract` — no embed URL is injected, the fence stays as-is. */
export function isExcluded(overrides: Record<string, string>): boolean {
  return overrides.exclude !== undefined && overrides.exclude !== "false";
}
