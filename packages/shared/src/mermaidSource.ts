const FRONTMATTER_DELIMITER_RE = /^([ \t]*)---[ \t]*$/;
const DIRECTIVE_OPEN_RE = /^[ \t]*%%\{/;
const COMMENT_RE = /^[ \t]*(?:%%|#)/;
const ACC_DESCR_OPEN_RE = /^[ \t]*accDescr[ \t]*\{/i;
const PARTICIPANT_RE = /^[ \t]*(?:create[ \t]+)?(?:participant|actor)\b/i;
const PARTICIPANT_AS_RE = /[ \t]+as[ \t]+/i;
const REST_OF_LINE_KEYWORD_RE =
  /^([ \t]*(?:loop|alt|else|opt|par_over|par|and|critical|option|break|box|title)(?:[ \t]*:)?[ \t]+)(.*)$/i;

function escapeInlineSemicolons(text: string): string {
  // Keep existing Mermaid entities (#59;, #amp;, ...) and trailing statement terminators.
  return text.replace(/#\w+;|;(?=[ \t]*\S)/g, (match) => (match === ";" ? "#59;" : match));
}

function escapeParticipantAlias(content: string, searchFrom: number): string {
  const match = PARTICIPANT_AS_RE.exec(content.slice(searchFrom));
  if (!match) return content;
  const splitAt = searchFrom + match.index + match[0].length;
  return content.slice(0, splitAt) + escapeInlineSemicolons(content.slice(splitAt));
}

/**
 * Escapes inline semicolons in Mermaid sequence diagram text fields as `#59;`.
 * Mermaid's sequence grammar treats bare `;` as a statement separator (`NEWLINE`),
 * so prose like `Orch->>Orch: Upload to S3; keep last K` fails to parse unless escaped.
 */
export function escapeSequenceDiagramSemicolons(source: string): string {
  if (!source.includes(";")) return source;

  const lines = source.split("\n");
  const out: string[] = [];
  let sawContent = false;
  let frontmatterClose: string | null = null;
  let inDirective = false;
  let inAccDescr = false;
  let inParticipantConfig = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const lineEnding = line.endsWith("\r") ? "\r" : "";
    const content = lineEnding ? line.slice(0, -1) : line;

    if (!sawContent) {
      if (content.trim() === "") {
        out.push(line);
        continue;
      }
      sawContent = true;
      const fmMatch = FRONTMATTER_DELIMITER_RE.exec(content);
      if (fmMatch) {
        const closeDelimiter = `${fmMatch[1]}---`;
        const hasClose = lines
          .slice(index + 1)
          .some((candidate) => candidate.replace(/\r$/, "").trimEnd() === closeDelimiter);
        if (hasClose) {
          frontmatterClose = closeDelimiter;
          out.push(line);
          continue;
        }
      }
    }

    if (frontmatterClose !== null) {
      if (content.trimEnd() === frontmatterClose) {
        frontmatterClose = null;
      }
      out.push(line);
      continue;
    }

    if (inDirective) {
      if (content.includes("}%%")) inDirective = false;
      out.push(line);
      continue;
    }
    if (DIRECTIVE_OPEN_RE.test(content)) {
      if (!content.includes("}%%")) inDirective = true;
      out.push(line);
      continue;
    }
    if (COMMENT_RE.test(content)) {
      out.push(line);
      continue;
    }

    if (inAccDescr) {
      if (content.includes("}")) inAccDescr = false;
      out.push(line);
      continue;
    }
    if (ACC_DESCR_OPEN_RE.test(content)) {
      if (!content.includes("}")) inAccDescr = true;
      out.push(line);
      continue;
    }

    if (inParticipantConfig) {
      const closeIndex = content.indexOf("}");
      if (closeIndex !== -1) {
        inParticipantConfig = false;
        out.push(escapeParticipantAlias(content, closeIndex + 1) + lineEnding);
        continue;
      }
      out.push(line);
      continue;
    }

    const participantMatch = PARTICIPANT_RE.exec(content);
    if (participantMatch) {
      const configOpen = content.indexOf("@{");
      if (configOpen !== -1) {
        const configClose = content.indexOf("}", configOpen + 2);
        if (configClose === -1) {
          inParticipantConfig = true;
          out.push(line);
          continue;
        }
        out.push(escapeParticipantAlias(content, configClose + 1) + lineEnding);
        continue;
      }
      let actorStart = participantMatch[0].length;
      while (
        actorStart < content.length &&
        (content[actorStart] === " " || content[actorStart] === "\t")
      ) {
        actorStart += 1;
      }
      out.push(escapeParticipantAlias(content, actorStart + 1) + lineEnding);
      continue;
    }

    if (!content.includes(";")) {
      out.push(line);
      continue;
    }

    const keywordMatch = REST_OF_LINE_KEYWORD_RE.exec(content);
    if (keywordMatch) {
      out.push(keywordMatch[1]! + escapeInlineSemicolons(keywordMatch[2]!) + lineEnding);
      continue;
    }

    const colonIndex = content.indexOf(":");
    if (colonIndex !== -1) {
      out.push(
        content.slice(0, colonIndex + 1) +
          escapeInlineSemicolons(content.slice(colonIndex + 1)) +
          lineEnding,
      );
      continue;
    }

    out.push(line);
  }

  return out.join("\n");
}
