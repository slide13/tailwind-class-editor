export interface ClassCandidate {
  value: string;
  start: number;
  end: number;
  /** Index of the string literal the class came from, in order of appearance. */
  group?: number;
}

export interface ClassAttribute {
  /** Attribute name as written: `class`, `className` or `:class`. */
  name: string;
  nameStart: number;
  nameEnd: number;
  /** Static class candidates found in the attribute value, in source order. */
  candidates: ClassCandidate[];
  /**
   * Offset of the closing quote of the attribute's first string literal: where
   * new classes go when that string has no class yet.
   */
  insertAt?: number;
}

interface ScanState {
  output: ClassCandidate[];
  nextGroup: number;
  firstClose?: number;
}

const attributePattern = /(^|[\s<{])(:?(?:class|className))\s*=\s*/g;

export function extractClassAttributes(text: string): ClassAttribute[] {
  const attributes: ClassAttribute[] = [];

  for (const match of text.matchAll(attributePattern)) {
    const prefix = match[1] ?? "";
    const name = match[2] ?? "";
    const nameStart = (match.index ?? 0) + prefix.length;
    const valueStart = (match.index ?? 0) + match[0].length;
    const opener = text[valueStart];
    const state: ScanState = { output: [], nextGroup: 0 };

    if (opener === '"' || opener === "'" || opener === "`") {
      if (name.startsWith(":")) {
        scanQuotedExpression(text, valueStart, state);
      } else {
        scanString(text, valueStart, state);
      }
    } else if (opener === "{") {
      scanExpression(text, valueStart + 1, state);
    } else {
      continue;
    }

    attributes.push({
      name,
      nameStart,
      nameEnd: nameStart + name.length,
      candidates: uniqueCandidates(state.output),
      insertAt: state.firstClose
    });
  }

  return attributes;
}

export function extractClassCandidates(text: string): ClassCandidate[] {
  return uniqueCandidates(extractClassAttributes(text).flatMap((attribute) => attribute.candidates));
}

/** Returns the class attribute whose name covers the given offset. */
export function findClassAttributeAt(text: string, offset: number): ClassAttribute | undefined {
  return extractClassAttributes(text).find(
    (attribute) => offset >= attribute.nameStart && offset <= attribute.nameEnd
  );
}

function scanQuotedExpression(text: string, opening: number, state: ScanState): number {
  const outerQuote = text[opening];
  for (let index = opening + 1; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\") {
      index += 1;
    } else if (character === outerQuote) {
      return index;
    } else if (character === "'" || character === '"' || character === "`") {
      index = scanString(text, index, state);
    }
  }
  return text.length;
}

function scanExpression(text: string, from: number, state: ScanState): number {
  let depth = 1;
  for (let index = from; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"' || character === "'" || character === "`") {
      index = scanString(text, index, state);
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return text.length;
}

function scanString(text: string, opening: number, state: ScanState): number {
  const quote = text[opening];
  const group = state.nextGroup;
  state.nextGroup += 1;
  let chunkStart = opening + 1;

  for (let index = opening + 1; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (quote === "`" && character === "$" && text[index + 1] === "{") {
      tokenize(text, chunkStart, index, group, state.output);
      index = scanExpression(text, index + 2, state);
      chunkStart = index + 1;
      continue;
    }
    if (character === quote) {
      tokenize(text, chunkStart, index, group, state.output);
      if (group === 0) state.firstClose = index;
      return index;
    }
  }

  return text.length;
}

function tokenize(
  text: string,
  start: number,
  end: number,
  group: number,
  output: ClassCandidate[]
): void {
  const value = text.slice(start, end);
  const tokenPattern = /\S+/g;
  for (const token of value.matchAll(tokenPattern)) {
    const tokenStart = start + (token.index ?? 0);
    output.push({
      value: token[0],
      start: tokenStart,
      end: tokenStart + token[0].length,
      group
    });
  }
}

function uniqueCandidates(candidates: ClassCandidate[]): ClassCandidate[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.start}:${candidate.end}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
