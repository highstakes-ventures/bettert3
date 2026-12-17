import { describe, expect, it } from "vite-plus/test";

import { escapeSequenceDiagramSemicolons } from "./mermaidSource.ts";

describe("escapeSequenceDiagramSemicolons", () => {
  it("escapes inline semicolons in sequence messages, notes, aliases, and block headers", () => {
    const source = [
      "sequenceDiagram",
      "    participant Page as Chromium Page (DOM + Portals)",
      "    participant Orch as run_simulation; orchestrator",
      '    participant Worker@{ "type": "actor" } as Pool; Primary',
      "    Note over Page,Orch: first; second",
      "    loop every 5s; max 3 retries",
      "        Orch->>Orch: Upload JPEG to S3; keep last K JPEGs in RAM for grading only",
      "        Orch->>Worker: step 1; step 2; step 3",
      "    end",
    ].join("\n");

    expect(escapeSequenceDiagramSemicolons(source)).toBe(
      [
        "sequenceDiagram",
        "    participant Page as Chromium Page (DOM + Portals)",
        "    participant Orch as run_simulation#59; orchestrator",
        '    participant Worker@{ "type": "actor" } as Pool#59; Primary',
        "    Note over Page,Orch: first#59; second",
        "    loop every 5s#59; max 3 retries",
        "        Orch->>Orch: Upload JPEG to S3#59; keep last K JPEGs in RAM for grading only",
        "        Orch->>Worker: step 1#59; step 2#59; step 3",
        "    end",
      ].join("\n"),
    );
  });

  it("preserves entities, trailing terminators, frontmatter, directives, comments, and accDescr blocks", () => {
    const source = [
      "---",
      "title: Flow; v2",
      "---",
      '%%{init: {"sequence": {"mirrorActors": false}}}%%',
      "sequenceDiagram",
      "    %% comment; untouched",
      "    accDescr {",
      "        line 1; untouched",
      "    }",
      "    participant A;",
      "    A->>B: already escaped #59; and bare ; plus #35;1",
      "    B->>A: trailing terminator;",
    ].join("\n");

    expect(escapeSequenceDiagramSemicolons(source)).toBe(
      [
        "---",
        "title: Flow; v2",
        "---",
        '%%{init: {"sequence": {"mirrorActors": false}}}%%',
        "sequenceDiagram",
        "    %% comment; untouched",
        "    accDescr {",
        "        line 1; untouched",
        "    }",
        "    participant A;",
        "    A->>B: already escaped #59; and bare #59; plus #35;1",
        "    B->>A: trailing terminator;",
      ].join("\n"),
    );
  });
});
