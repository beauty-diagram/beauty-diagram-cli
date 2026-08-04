# Changelog

All notable changes to `@beauty-diagram/cli` are documented here.

## [0.5.4] - 2026-08-04

### Chores

- **release**: drive releases through npm version

### Other

- Raise inline embed cap to 10 KB and add the missing bd embed-url guard

## [0.5.3] - 2026-06-16

### Changed: npm package metadata (discoverability + homepage link)

- Added `keywords`, `homepage` (`https://www.beauty-diagram.com`), `repository`, and `bugs` to `package.json`. No runtime or behaviour change — this improves npm search ranking for terms like `mermaid` / `diagram-as-code` and surfaces a homepage + repository link on the npmjs.com package page (a dofollow-equivalent link from a high-authority domain).

## [0.5.2] - 2026-06-16

### Fixed: `bd:bg` now forwards white / dark / transparent (was transparent-only)

- `%% bd:bg=<value>` previously dropped everything except `transparent` before reaching the API. The CLI now forwards whatever `bg` you set — `theme` / `white` / `dark` / `transparent` — and the server validates (unknown values fall back to `theme`). Applies to `bd beautify`, `bd export`, `bd share`, and `bd extract` (inline + sidecar embeds).

## [0.5.1] - 2026-06-10

### New: `bd:exclude` directive

- `%% bd:exclude` (mermaid) / `' bd:exclude` (plantuml) opts a block out of Beauty Diagram entirely. `bd extract` leaves the fence untouched in all three modes: inline (no embed URL, no size-cap warning), `--assets-dir` sidecar (no asset rendered; stale assets become `--clean` orphans), and `--share` (no token minted).
- Directive grammar now accepts a valueless form: `bd:KEY` parses as `KEY=true`.

## [0.5.0] - 2026-05-22

### New: `bd extract --share` watermark-free inline embed mode

- `bd extract --share` mints a per-source share token via `POST /v1/share` for every fence in the input Markdown and embeds `/v1/share/<token>.svg` URLs instead of the anonymous `/v1/beautify.svg`. Owner-attributed renders are watermark-free for Pro and Premium plans.
- Per-source local cache at `$XDG_CACHE_HOME/bd-cli/share-tokens.json` (Windows: `%LOCALAPPDATA%\bd\cache\share-tokens.json`) keyed by an owner-tagged hash. Re-running `bd extract --share` on unchanged markdown burns zero additional quota.
- Identical fences within one file are deduplicated — a doc with three copies of the same source consumes one quota slot, not three.
- New marker attribute `share=true` on `bd:inline-img` blocks distinguishes share-mode markers from anonymous markers. Re-running anonymous mode preserves share-mode markers (never downgrades).
- New flag `--re-mint` (only valid with `--share`) forces every fence through a fresh `POST /v1/share` ignoring the local cache. Useful when a collaborator wants to take ownership of share tokens currently minted by another team member.
- `--share` and `--assets-dir` are mutually exclusive — `--share` does inline URLs only, `--assets-dir` writes local SVG files.
- `--share` requires an API key (`bd auth login` first); attempting without one exits 1 with a sign-up hint.

Matches the per-page share-mode behavior already shipped in the Obsidian and VS Code plugins (`bd-share: true` front-matter / "Toggle share mode for this page" command). See `docs/architecture/share-mechanism.md` §5.3 in the main repo for the per-channel behavior table.

## [1.4.0] - 2026-05-05

### Breaking default change

- `bd extract` now defaults to **inline embed URLs** instead of sidecar SVG files.
  - To preserve previous behavior, pass `--assets-dir ./img` (or any path).
  - Inline mode produces `<img src="https://api.beauty-diagram.com/v1/beautify.svg?source=...">` references with no API calls during extract, no files written, and no quota consumption — but every URL carries a "Powered by Beauty Diagram" watermark (anonymous endpoint contract).
  - Sidecar mode (`--assets-dir`) remains plan-aware via `/v1/export`: Pro/Premium plans get watermark-free output, free plan gets watermarked output, and quota applies.
  - Blocks larger than 5 KB UTF-8 are skipped in inline mode (URL length cap); use sidecar mode for those.

### Why

`/v1/export` quota was too tight for anonymous and free plan users to finish even one README of fenced blocks, blocking new-user first-run UX. Inline embed mode requires no quota and works for any plan (with watermark trade-off for free).

### Other changes

- `bd extract` prints a one-time first-run hint (via `~/.config/bd/state.json`) directing sidecar-wanting users to `--assets-dir`.
- Blocks exceeding the 5 KB inline cap print a per-block warning and cause exit code 1 (partial failure); other blocks in the same file are still processed.
- Summary line now reports the active mode: `bd extract (inline): ...` or `bd extract (sidecar): ...`.
