// __tests__/parse-directives.test.ts

import { describe, it, expect } from "vitest";
import { parseDirectives } from "../src/lib/parse-directives.js";

describe("parseDirectives — mermaid", () => {
  it("returns empty overrides and original source when no directive line", () => {
    const source = "flowchart LR\n  A --> B\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides).toEqual({});
    expect(result.source).toBe(source);
  });

  it("parses a single theme directive", () => {
    const source = "%% bd:theme=memphis\nflowchart LR\n  A --> B\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides).toEqual({ theme: "memphis" });
    expect(result.source).toBe("flowchart LR\n  A --> B\n");
  });

  it("parses theme + bg, two directive lines", () => {
    const source = "%% bd:theme=memphis\n%% bd:bg=transparent\nflowchart LR\n  A --> B\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides).toEqual({ theme: "memphis", bg: "transparent" });
    expect(result.source).toBe("flowchart LR\n  A --> B\n");
  });

  it("tolerates blank lines between directives", () => {
    const source = "%% bd:theme=atlas\n\n%% bd:bg=transparent\nflowchart LR\n  A --> B\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides).toEqual({ theme: "atlas", bg: "transparent" });
    expect(result.source).toBe("flowchart LR\n  A --> B\n");
  });

  it("stops at first non-directive, non-blank line", () => {
    const source = "%% bd:theme=modern\nflowchart LR\n%% bd:bg=transparent\n  A --> B\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides).toEqual({ theme: "modern" });
    // The second `%% bd:bg=...` comes after a real line, so it stays in body.
    expect(result.source).toBe("flowchart LR\n%% bd:bg=transparent\n  A --> B\n");
  });

  it("is whitespace tolerant (leading/trailing spaces around directive)", () => {
    const source = "  %% bd:theme=neon  \nflowchart LR\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides).toEqual({ theme: "neon" });
    expect(result.source).toBe("flowchart LR\n");
  });

  it("parses unknown keys without erroring (forward-compat)", () => {
    const source = "%% bd:mode=fancy\nflowchart LR\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides).toEqual({ mode: "fancy" });
    expect(result.source).toBe("flowchart LR\n");
  });

  it("normalises key to lowercase", () => {
    const source = "%% bd:Theme=modern\nflowchart LR\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides.theme).toBe("modern");
  });

  it("preserves original source untouched when no directives match", () => {
    const source = "sequenceDiagram\n  A->>B: hello\n";
    const result = parseDirectives("mermaid", source);
    expect(result.source).toBe(source);
  });

  it("handles source with only directive lines (empty body)", () => {
    const source = "%% bd:theme=modern\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides).toEqual({ theme: "modern" });
    expect(result.source).toBe("");
  });

  it("handles empty string source", () => {
    const result = parseDirectives("mermaid", "");
    expect(result.overrides).toEqual({});
    expect(result.source).toBe("");
  });
});

describe("parseDirectives — plantuml", () => {
  it("parses a single theme directive using ' marker", () => {
    const source = "' bd:theme=sketch\n@startuml\nA -> B\n@enduml\n";
    const result = parseDirectives("plantuml", source);
    expect(result.overrides).toEqual({ theme: "sketch" });
    expect(result.source).toBe("@startuml\nA -> B\n@enduml\n");
  });

  it("parses theme + bg for plantuml", () => {
    const source = "' bd:theme=modern\n' bd:bg=transparent\n@startuml\nA -> B\n@enduml\n";
    const result = parseDirectives("plantuml", source);
    expect(result.overrides).toEqual({ theme: "modern", bg: "transparent" });
    expect(result.source).toBe("@startuml\nA -> B\n@enduml\n");
  });

  it("does not match mermaid marker for plantuml format", () => {
    const source = "%% bd:theme=neon\n@startuml\nA -> B\n@enduml\n";
    const result = parseDirectives("plantuml", source);
    expect(result.overrides).toEqual({});
    expect(result.source).toBe(source);
  });

  it("tolerates blank lines between plantuml directives", () => {
    const source = "' bd:theme=retro\n\n' bd:bg=transparent\n@startuml\nA -> B\n@enduml\n";
    const result = parseDirectives("plantuml", source);
    expect(result.overrides).toEqual({ theme: "retro", bg: "transparent" });
    expect(result.source).toBe("@startuml\nA -> B\n@enduml\n");
  });
});

describe("parseDirectives — value formats", () => {
  it("accepts hyphenated theme values", () => {
    const source = "%% bd:theme=memphis-dark\nflowchart LR\n";
    const result = parseDirectives("mermaid", source);
    expect(result.overrides.theme).toBe("memphis-dark");
  });
});
