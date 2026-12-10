import { escapedCharacter } from "./class-sheet.js";

/** Where a Tailwind class name is being typed in a class sheet selector. */
export interface SelectorCompletion {
  /** Range of the class name to replace (without its leading dot). */
  start: number;
  end: number;
  /** The typed part of the class name, unescaped (`md:p`). */
  token: string;
  /** Variants already typed, with the trailing colon (`md:hover:`). */
  prefix: string;
  /** No dot yet: insert one before the class name. */
  needsDot: boolean;
  /** The selector has no `{}` yet: insert an empty body after it. */
  needsBody: boolean;
  /** The typed text uses CSS escapes, so filtering must use them too. */
  escaped: boolean;
}

export function selectorCompletionAt(text: string, offset: number): SelectorCompletion | undefined {
  for (const comment of text.matchAll(/\/\*[\s\S]*?\*\//g)) {
    const start = comment.index ?? 0;
    if (offset > start && offset < start + comment[0].length) return undefined;
  }
  const blanked = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const before = blanked.slice(0, offset);
  if (before.includes("/*")) return undefined;

  let depth = 0;
  for (const character of before) {
    if (character === "{") depth += 1;
    else if (character === "}") depth -= 1;
  }
  if (depth > 0) return undefined;

  const selectorStart = before.lastIndexOf("}") + 1;
  const selector = before.slice(selectorStart);
  const typedStart = selectorStart + (selector.length - selector.trimStart().length);

  // The class name starts after the last top-level dot of the selector.
  let tokenStart = -1;
  let brackets = 0;
  for (let index = typedStart; index < offset; index += 1) {
    const character = blanked[index]!;
    if (character === "\\") index += 1;
    else if (character === "[" || character === "(") brackets += 1;
    else if (character === "]" || character === ")") brackets -= 1;
    else if (
      character === "." &&
      brackets === 0 &&
      !(/\d/.test(blanked[index - 1] ?? "") && /\d/.test(blanked[index + 1] ?? ""))
    ) {
      tokenStart = index + 1;
    }
  }
  const needsDot = tokenStart === -1;
  if (needsDot) tokenStart = typedStart;

  const raw = text.slice(tokenStart, offset);
  if (/\s/.test(raw) || /[{}]/.test(raw)) return undefined;
  const token = unescape(raw);

  const after = /^(?:\\.|[^\s{}.\\])*/.exec(blanked.slice(offset))?.[0] ?? "";
  const rest = blanked.slice(offset + after.length);
  const nextBrace = /[{}]/.exec(rest)?.[0];

  return {
    start: tokenStart,
    end: offset + after.length,
    token,
    prefix: variantPrefix(token),
    needsDot,
    needsBody: nextBrace !== "{",
    escaped: raw.includes("\\")
  };
}

/** `md:hover:p-` → `md:hover:`, ignoring colons inside `[...]`. */
export function variantPrefix(token: string): string {
  let depth = 0;
  let end = 0;
  for (let index = 0; index < token.length; index += 1) {
    const character = token[index];
    if (character === "[" || character === "(") depth += 1;
    else if (character === "]" || character === ")") depth -= 1;
    else if (character === ":" && depth === 0) end = index + 1;
  }
  return token.slice(0, end);
}

function unescape(text: string): string {
  return text.replace(/\\(?:([0-9a-fA-F]{1,6}) ?|([\s\S]))/g, (_, hex: string | undefined, character: string) =>
    hex ? escapedCharacter(hex) : character
  );
}
