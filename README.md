# @beauty-diagram/cli

Beauty Diagram command-line interface — `bd`.

Render Mermaid / PlantUML into sleek, modern visuals, share a public link, or run
AI refinements straight from the terminal. Talks to the public API at
`https://api.beauty-diagram.com/v1/*` (or any URL you set via `--base-url`).

## Install

```bash
# Run without installing
npx @beauty-diagram/cli beautify flow.mmd --out flow.svg

# Or install globally
npm install -g @beauty-diagram/cli
bd beautify flow.mmd --out flow.svg
```

The package has zero runtime dependencies; cold start under `npx` should be
sub-second.

## Authentication

Three modes, lowest-friction first:

1. **Anonymous demo** — no setup. Watermarked SVG, IP rate limited. Great for
   the first run or for quick `npx` smoke tests.
2. **`BEAUTY_DIAGRAM_API_KEY` env** — for CI / scripts. The CLI never logs the
   raw key.
3. **`bd auth login`** — saves a key to your OS config dir
   (`~/.config/beauty-diagram/config.json` or the Windows equivalent).

```bash
# Save a key
bd auth login                     # paste when prompted
echo bd_live_... | bd auth login  # or pipe it in

# Or pass per-invocation
bd beautify flow.mmd --api-key bd_live_... --out flow.svg

# Inspect
bd auth status
```

Create keys at [`/account/api-keys`](https://www.beauty-diagram.com/account/api-keys).
Pick the smallest scope set that covers your workflow.

## Commands

```bash
bd themes
bd beautify   flow.mmd [--theme modern] [--out flow.svg]
bd export     flow.mmd [--theme modern] [--format svg|png] [--quality standard|high|max] [--out flow.svg]
bd batch      <paths...>     [--out-dir DIR] [--format svg|png] [--concurrency N] [--stop-on-error]
bd extract    <markdown...>  [--theme T] [--share | --assets-dir DIR] [--re-mint] [--concurrency N] [--dry-run] [--clean]
bd share      flow.mmd [--title "Release flow"] [--theme modern]
bd embed-url  flow.mmd [--theme modern] [--share]
bd ai generate "<prompt>" [--hint flowchart|sequence|...] [--out flow.mmd]
bd usage
```

`bd export --format png --quality max` requests a max-tier (4×) PNG. Quality
maps to internal scale (`standard` = 1×, `high` = 2×, `max` = 4×) and the
server caps the effective tier by plan (anonymous / free = standard, pro =
high, premium = max); when clamping happens the CLI prints a one-line note
pointing at the upgrade path. CJK labels in PNGs render as tofu boxes today
— use `--format svg` for diagrams with Chinese / Japanese / Korean text.

### File handling

- Pass `-` or omit `<file>` to read source from stdin.
- Pass `--out -` to write to stdout (binary bytes for PNG; safe to redirect to a file).
- File-extension hints set the source format: `.mmd`/`.mermaid` → mermaid, `.puml`/`.plantuml`/`.pu` → plantuml. Override with `--source-format mermaid|plantuml`.

### Source-level directives

If your file's first lines are `bd:` directives, the CLI honors them (and strips them from the source before rendering):

```bash
$ cat flow.mmd
%% bd:theme=classic
%% bd:bg=transparent
flowchart LR
  A --> B

$ bd beautify flow.mmd
# renders with theme=classic and bg=transparent
```

CLI flags override directives:

```bash
$ bd beautify flow.mmd --theme=modern
# renders with theme=modern (overrides %% bd:theme=classic in source)
```

Supported keys: `theme`, `bg`, `exclude`. For PlantUML, use `' bd:KEY=VALUE` instead. `%% bd:exclude` (no value needed) opts the block out of Beauty Diagram entirely — `bd extract` skips it (no embed URL, no sidecar asset).

Directive syntax rules:
- One directive per line, at the very start of the file.
- Blank lines between directives are tolerated.
- The first non-directive, non-blank line ends the directive block.
- Unknown keys are silently ignored (forward-compatible).
- `bg` accepts `theme` (default), `white`, `dark` (canvas ink is hue-lifted so edges and labels stay legible), or `transparent`. Unknown values fall back to `theme`.

### Agent-friendly examples

```bash
# Pipe agent-generated mermaid into the CLI without an intermediate file
echo "$mmd_from_agent" | bd beautify --theme modern --out diagrams/release.svg

# Share, then capture the URL for the agent to paste back to the user
url=$(bd share flow.mmd --title "Release flow")
echo "Diagram: $url"
```

## Batch render

Render many diagrams in parallel — one `/v1/export` request per file.

```bash
bd batch ./diagrams                          # recurse a directory
bd batch ./diagrams --out-dir ./svg          # write SVGs to ./svg/, preserving relative paths
bd batch a.mmd b.puml                        # explicit files
bd batch "diagrams/*.mmd" --format png       # single-segment glob (quote it)
bd batch ./d --concurrency 8 --theme neon
bd batch ./d --stop-on-error                 # abort on first failure (default: continue)
```

- Recurses directories looking for `.mmd`, `.puml`, `.plantuml`, `.pu`. Other files are ignored unless listed explicitly.
- Default concurrency is `4`. Each file becomes one independent request, so quota / rate limits behave the same as `bd export`.
- Default failure mode is **continue-on-error**: a per-file `✗` line is printed, the rest of the batch finishes, and the command exits `1` if any file failed.
- `--out-dir` must resolve inside the current working directory — paths that escape (e.g. `--out-dir ../../tmp`) are rejected for safety.

## Embed diagrams in Markdown

`bd extract` finds every ```` ```mermaid ```` / ```` ```plantuml ```` fenced
block in your Markdown files and injects an image reference just below each
block. Re-running is **idempotent** — unchanged blocks are skipped.

### Default: inline embed URLs (no API calls, no files)

```bash
bd extract README.md
bd extract docs/*.md --theme atlas
bd extract README.md --dry-run        # preview without writing
```

The default mode produces `<img>` URLs pointing at the anonymous
`/v1/beautify.svg` endpoint. No API calls happen during `bd extract` itself —
the URL encodes the source as a base64url query parameter and the browser
(or GitHub's image proxy) fetches the diagram on demand.

The injected block looks like:

```
<!-- bd:inline-img hash=a3f9c2b1 -->
![Diagram 1](https://api.beauty-diagram.com/v1/beautify.svg?source=<base64>&theme=...)
<!-- /bd:inline-img -->
```

Watermark policy: inline embed URLs always carry a "Powered by Beauty Diagram"
watermark regardless of plan or auth status — they use the anonymous endpoint.

Size cap: blocks whose UTF-8 source exceeds **10 KB** are skipped in inline
mode (URL length limits). `bd extract` prints a per-block warning and exits
with code 1 for partial failures. Use `--share` or `--assets-dir` for
large blocks (share mode POSTs the source, no URL-length issue).

### Share mode: watermark-free inline embeds (Pro/Premium)

Pass `--share` to mint a per-source share token for every fence and embed
`/v1/share/<token>.svg` URLs instead of anonymous `/v1/beautify.svg`.
Owner-attributed renders are watermark-free for Pro and Premium plans.

```bash
bd extract docs/*.md --share
bd extract README.md --share --re-mint    # force fresh tokens
```

Requires an API key (`bd auth login` first). Each unique fence source
consumes one share quota slot the first time it's seen; subsequent
runs of the same source pull from a local cache (`~/.cache/bd-cli/
share-tokens.json`, per-owner namespace) and burn zero additional quota.

Identical fences in the same file are deduplicated — a doc with three
copies of the same `graph TD\nA-->B` block consumes one quota slot,
not three.

The injected block looks like:

```
<!-- bd:inline-img hash=a3f9c2b1 share=true -->
![Diagram 1](https://api.beauty-diagram.com/v1/share/Xs4PqM2NkL8t.svg)
<!-- /bd:inline-img -->
```

The `share=true` attribute lets re-runs distinguish a share-mode marker
from an anonymous one. Re-running `bd extract --share` on a file that
already has `share=true` markers and unchanged sources is a no-op
(zero POSTs, zero diff). Re-running without `--share` on a file with
share-mode markers KEEPS the share markers in place — anonymous mode
never downgrades them.

**Re-minting**: by default, `bd extract --share` keeps an existing
`/v1/share/<token>.svg` URL as long as the source hasn't changed —
even if the token was minted by another collaborator. This avoids
chain-of-rewrites in multi-contributor PRs. Pass `--re-mint` if you
want every fence to go through a fresh `POST /v1/share` with your own
API key (consumes one quota slot per unique source).

`--share` and `--assets-dir` are mutually exclusive: `--share` does
inline embeds with no local files; `--assets-dir` writes local SVG
files (and is already watermark-free for Pro/Premium via `/v1/export`).

### Sidecar mode: local SVG files (Pro/Premium get watermark-free output)

Pass `--assets-dir` to opt into the previous sidecar behaviour. Each block
is rendered via `/v1/export`, written to a local SVG file, and an image
reference is injected:

```bash
bd extract docs/*.md --assets-dir ./img --concurrency 4
bd extract README.md --assets-dir ./img --clean   # also delete orphaned SVGs
```

The injected block looks like:

```
<!-- bd:img hash=a3f9c2b1 -->
![Diagram 1](./img/readme-a3f9c2b1.svg)
<!-- /bd:img -->
```

- `--assets-dir` must resolve inside either the Markdown's directory or the
  cwd — paths that escape (e.g. `../../etc`) are rejected.
- If a single block fails to render, SVGs already written for that document in
  the same run are cleaned up so the Markdown is never left half-injected.
- `/v1/export` quota applies (anonymous ~5/day, free ~30-50/month, pro/premium
  higher). Use inline mode (the default) to avoid quota consumption.
- `--concurrency` only applies in sidecar mode (inline needs no concurrency
  control — it makes no API calls).

## Embed URLs

`bd embed-url` prints the embed URL(s) for a local diagram source without uploading or saving it.

```bash
# Print both the inline (anonymous, watermarked) URL and share-mode instructions
bd embed-url ./architecture.mmd
bd embed-url ./architecture.mmd --theme atlas

# Save first as a share, then print only the clean share embed URL
bd embed-url ./architecture.mmd --share
```

Default output (no `--share`) shows two things:

```
Inline embed (anonymous, watermarked):
  https://api.beauty-diagram.com/v1/beautify.svg?source=<base64>&theme=atlas

Saved share embed (clean output if you have Pro):
  Run `bd share <file>` first, then use:
  https://api.beauty-diagram.com/v1/share/<id>.svg
```

With `--share` the command runs `bd share` internally and prints only the share URL, so the output is pipe-friendly:

```bash
url=$(bd embed-url ./architecture.mmd --share)
echo "![Architecture](${url})" >> README.md
```

The inline URL is always watermarked — it carries "Powered by Beauty Diagram" in the bottom-right corner regardless of plan or auth status. To get clean embed output, save the diagram with `bd share` (or `--share`) and use the resulting `/v1/share/<id>.svg` URL; watermark is removed for Pro and Premium plan owners.

## Configuration precedence

For each request, the CLI resolves the API key in this order:

1. `--api-key` flag
2. `BEAUTY_DIAGRAM_API_KEY` env var
3. Saved config (set via `bd auth login`)
4. None — falls through to anonymous demo

The base URL follows the same precedence with `--base-url` /
`BEAUTY_DIAGRAM_API_BASE_URL` / saved / `https://api.beauty-diagram.com`.

## Errors

The CLI exits with `1` on any non-2xx response and prints the API error code
plus message to stderr. Common codes:

| Code | Meaning |
|---|---|
| `not_authenticated` | No key, no session — sign in or use `bd auth login`. |
| `scope_missing` | Key lacks the scope the endpoint needs (e.g. `ai:write` for `bd ai generate`). Recreate the key with the missing scope. |
| `plan_not_allowed` | Plan does not include this capability. |
| `parse_failed` | Source did not parse as the declared format. |
| `quota_exhausted` | Plan limit reached for this period. |
| `rate_limited` | Anonymous IP bucket is full — wait or sign in. |
| `output_too_large` | Rasterized PNG exceeds the 8192 px ceiling. Lower `--quality` or simplify the diagram. |
| `not_yet_supported` | Reserved for endpoints that ship in later phases. |

## Privacy

Per-request privacy follows the API:

- Source is never persisted unless you explicitly call `bd share`.
- API logs store hashes / lengths / format — never the raw source or
  instruction text.

## Development

```bash
cd beauty-diagram-cli
npm install                          # one-time
npm run build                        # tsc → dist/
node dist/index.js help
```

Tests:

```bash
npm test
```
