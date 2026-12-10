import { evaluateCalc, resolveVariables, type ThemeLookup } from "./css-annotate.js";

export interface Declaration {
  property: string;
  value: string;
}

const commentPattern = /\/\*[\s\S]*?\*\//g;
const importantPattern = /\s*!important\s*$/i;

/** Collects the declarations of Tailwind-generated CSS, at any nesting depth. */
export function declarationsFromCss(css: string): Declaration[] {
  const source = stripPropertyRules(css).replace(commentPattern, "");
  const declarations: Declaration[] = [];
  for (const match of source.matchAll(/([-\w]+)\s*:\s*([^;{}]+);/g)) {
    declarations.push({
      property: match[1]!,
      value: match[2]!.replace(importantPattern, "").trim()
    });
  }
  return declarations;
}

// `@property` registrations are implementation details of Tailwind's internal
// --tw-* variables, not declarations of the utility itself.
export function stripPropertyRules(css: string): string {
  return css.replace(/@property\s+[^{]+\{[^}]*\}/g, "").trim();
}

export type ParseResult = { declarations: Declaration[] } | { error: string };

/** Parses `prop: value; prop: value` as typed by the user. */
export function parseDeclarations(text: string): ParseResult {
  const declarations: Declaration[] = [];
  for (const part of splitTopLevel(text.replace(commentPattern, ""), ";")) {
    const source = part.trim();
    if (!source) continue;
    const colon = source.indexOf(":");
    const property = colon === -1 ? "" : source.slice(0, colon).trim();
    const value = colon === -1 ? "" : source.slice(colon + 1).replace(importantPattern, "").trim();
    if (!/^-?-?[A-Za-z][-\w]*$/.test(property) || !value) {
      return { error: `Expected "property: value", got "${source}"` };
    }
    declarations.push({ property: propertyName(property), value });
  }
  return { declarations };
}

/** Property names ignore case, except those of custom properties such as `--myVar`. */
function propertyName(property: string): string {
  return property.startsWith("--") ? property : property.toLowerCase();
}

export function formatDeclarations(declarations: Declaration[]): string {
  return declarations.map(({ property, value }) => `${property}: ${value}`).join("; ");
}

/** A readable value: theme variables resolved and simple calc() evaluated. */
export function displayValue(value: string, lookup: ThemeLookup): string {
  const resolved = resolveVariables(value, lookup);
  return evaluateCalc(resolved) ?? resolved;
}

/**
 * Order-independent key for a set of declarations, so that `padding: 24px`,
 * `padding: 1.5rem` and `padding: calc(var(--spacing) * 6)` compare equal.
 */
export function declarationsSignature(
  declarations: Declaration[],
  lookup: ThemeLookup,
  rootFontSize = 16
): string {
  return declarations
    .map(({ property, value }) => {
      const name = propertyName(property);
      return `${name}:${normalizeValue(value, lookup, rootFontSize, name.startsWith("--"))}`;
    })
    .sort()
    .join(";");
}

/**
 * Parts of a value that are compared as written: quoted strings, the
 * argument of `url()`, and dashed identifiers such as `var(--myVar)`.
 */
const verbatimPattern = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?<=\burl\(\s*)[^\s"')][^\s)]*|--[-\w]+/gi;

/**
 * Lengths in px, spacing evened out and, unless `keepCase`, the rest of the
 * value in lowercase: keywords, units, colors and function names ignore case.
 * So do names such as `grid-area: Header` here, though CSS keeps theirs.
 */
function normalizeValue(value: string, lookup: ThemeLookup, rootFontSize: number, keepCase: boolean): string {
  const normalize = (text: string): string => {
    const normalized = text
      .replace(/(^|[^\w.-])(-?(?:\d+\.?\d*|\.\d+))rem\b/gi, (_, before: string, amount: string) =>
        `${before}${Math.round(Number(amount) * rootFontSize * 10000) / 10000}px`
      )
      .replace(/(^|[^\w.-])-?0+(?:\.0+)?(?:px|em|rem)?(?![\w.%])/gi, "$10")
      .replace(/\s+/g, " ")
      .replace(/\s*([,()/])\s*/g, "$1");
    return keepCase ? normalized : normalized.toLowerCase();
  };
  const resolved = displayValue(value.replace(commentPattern, "").replace(importantPattern, ""), lookup);
  let result = "";
  let start = 0;
  for (const match of resolved.matchAll(verbatimPattern)) {
    result += normalize(resolved.slice(start, match.index)) + match[0];
    start = match.index + match[0].length;
  }
  return (result + normalize(resolved.slice(start))).trim();
}

export interface CandidateParts {
  /** Variant prefix including the trailing colon, e.g. `md:hover:`. */
  variants: string;
  /** The utility without variants and important marker. */
  base: string;
  important: "" | "prefix" | "suffix";
}

export function splitCandidate(candidate: string): CandidateParts {
  const segments = splitTopLevel(candidate, ":");
  let base = segments.pop() ?? "";
  const variants = segments.length ? `${segments.join(":")}:` : "";
  let important: CandidateParts["important"] = "";
  if (base.startsWith("!")) {
    important = "prefix";
    base = base.slice(1);
  } else if (base.endsWith("!")) {
    important = "suffix";
    base = base.slice(0, -1);
  }
  return { variants, base, important };
}

export function joinCandidate({ variants, base, important }: CandidateParts): string {
  if (important === "prefix") return `${variants}!${base}`;
  if (important === "suffix") return `${variants}${base}!`;
  return `${variants}${base}`;
}

/** Encodes a CSS value for use inside Tailwind's `[...]` arbitrary syntax. */
export function arbitraryValue(value: string): string {
  return value.trim().replace(/_/g, "\\_").replace(/\s+/g, "_");
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === "(" || character === "[") {
      depth += 1;
    } else if (character === ")" || character === "]") {
      depth -= 1;
    } else if (character === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}
