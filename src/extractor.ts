export interface ClassCandidate {
  value: string;
  start: number;
  end: number;
  /** Index of the string literal the class came from, in the attribute's `strings`. */
  group?: number;
}

/** A string literal of a class attribute whose text is a class list. */
export interface ClassString {
  /** Offset of the opening delimiter. */
  start: number;
  /** Offset of the closing delimiter: where classes go when it has none yet. */
  close: number;
  /** The delimiter: `"`, `'` or a backtick. */
  quote: string;
  /** Quote of the enclosing HTML attribute when the string is inside one (Vue `:class="…"`, Svelte `class="{…}"`). */
  outer?: string;
  /**
   * Whether its classes always apply: false in a branch of a condition, after
   * `&&`, `||` or `??`, in an object literal, or in a call of a function other
   * than a known class helper such as `cn` or `clsx`.
   */
  unconditional: boolean;
  /** Joined with `+` to the expression before it: `variant + "-lg"`. */
  joinedBefore?: boolean;
  /** Joined with `+` to the expression after it: `"btn-" + variant`. */
  joinedAfter?: boolean;
}

export interface ClassAttribute {
  /** Attribute name as written: `class`, `className` or `:class`. */
  name: string;
  nameStart: number;
  nameEnd: number;
  /** Offset just past the value: after its closing quote or brace. */
  end: number;
  /** Static class candidates found in the attribute value, in source order. */
  candidates: ClassCandidate[];
  /** String literals holding classes, in order of appearance. */
  strings: ClassString[];
  /**
   * Index in `strings` of the first string whose classes always apply: where
   * new classes go. Undefined when every string is conditional, or joined to
   * unknown text on both sides.
   */
  target?: number;
}

interface Scan {
  text: string;
  output: ClassCandidate[];
  strings: ClassString[];
  /** Quote of the HTML attribute around the expression: Vue `:class`, or Svelte `{…}` in `class`. */
  outer?: string;
}

interface Frame {
  closer: string;
  /** Strings in this frame are conditional whatever their position. */
  conditional: boolean;
  /** A condition operator (`?`, `&&`, `||`, `??`) was seen in the current comma-separated part. */
  afterCondition: boolean;
  /**
   * Strings here are not class names: arguments of a function other than a
   * class helper (`buttonVariants({ variant: "ghost" })`), or member keys
   * such as `styles["x"]`.
   */
  ignored: boolean;
  /** An object literal (or a block): only its property names are class names. */
  object: boolean;
  /** In an object literal, after the `:` of the current property. */
  value: boolean;
}

/** Whether strings at the current position of the frame are not class names. */
function ignores(frame: Frame): boolean {
  return frame.ignored || (frame.object && frame.value);
}

const attributePattern = /(^|[\s<{])(:?(?:class|className))\s*=\s*/g;

/** Functions that join their string arguments into a class list. */
const classHelpers = new Set(["cn", "clsx", "classnames", "classNames", "cx", "twMerge", "twJoin", "tw"]);
const keywords = new Set(["return", "typeof", "void", "await", "in", "of", "case", "new", "delete", "yield"]);

export function extractClassAttributes(text: string): ClassAttribute[] {
  const attributes: ClassAttribute[] = [];

  for (const match of text.matchAll(attributePattern)) {
    const prefix = match[1] ?? "";
    const name = match[2] ?? "";
    const nameStart = (match.index ?? 0) + prefix.length;
    const valueStart = (match.index ?? 0) + match[0].length;
    const opener = text[valueStart];
    const scan: Scan = { text, output: [], strings: [] };

    let close: number;
    if (opener === '"' || opener === "'" || opener === "`") {
      if (name.startsWith(":")) {
        scan.outer = opener;
        close = scanExpression(scan, valueStart + 1, opener, true);
      } else {
        close = scanString(scan, valueStart, true, true);
      }
    } else if (opener === "{") {
      close = scanExpression(scan, valueStart + 1, "}", true);
    } else {
      continue;
    }

    // A class written into `a + "-" + b` would be glued to unknown text either way.
    const target = scan.strings.findIndex(
      (string) => string.unconditional && !(string.joinedBefore && string.joinedAfter)
    );
    attributes.push({
      name,
      nameStart,
      nameEnd: nameStart + name.length,
      end: Math.min(close + 1, text.length),
      candidates: uniqueCandidates(scan.output),
      strings: scan.strings,
      target: target >= 0 ? target : undefined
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

/** Returns the class attribute whose name or value covers the given offset. */
export function findClassAttributeAround(text: string, offset: number): ClassAttribute | undefined {
  return extractClassAttributes(text)
    .filter((attribute) => offset >= attribute.nameStart && offset <= attribute.end)
    .pop();
}

/**
 * Spells a class so it can be written into the string without ending it:
 * Tailwind accepts either quote in arbitrary values, so `content-['OK']`
 * becomes `content-["OK"]` in a single-quoted string. Undefined when neither
 * spelling fits, e.g. a class with both quotes.
 */
export function spellClassFor(value: string, string: ClassString): string | undefined {
  const fits = (candidate: string): boolean =>
    !candidate.includes(string.quote) &&
    !(string.outer && candidate.includes(string.outer)) &&
    !(string.quote === "`" && candidate.includes("${"));
  if (fits(value)) return value;
  const swapped = value.replace(/['"]/g, (quote) => (quote === "'" ? '"' : "'"));
  return fits(swapped) ? swapped : undefined;
}

/**
 * Scans a JavaScript expression up to `closer` at its top level, collecting
 * the strings that produce classes. Returns the offset of `closer`.
 */
function scanExpression(scan: Scan, from: number, closer: string, unconditional: boolean): number {
  const { text } = scan;
  const frames: Frame[] = [
    { closer, conditional: !unconditional, afterCondition: false, ignored: false, object: false, value: false }
  ];

  for (let index = from; index < text.length; index += 1) {
    const character = text[index]!;
    const frame = frames[frames.length - 1]!;

    // An expression in an HTML attribute ends at the attribute's quote, however deep.
    if (character === scan.outer || (character === closer && frames.length === 1)) return index;
    if (")]}".includes(character)) {
      const depth = frames.map((entry) => entry.closer).lastIndexOf(character);
      if (depth === 0) return index;
      if (depth > 0) frames.length = depth;
      continue;
    }

    if (character === '"' || character === "'" || character === "`") {
      const outputLength = scan.output.length;
      const stringsLength = scan.strings.length;
      const end = scanString(scan, index, !frame.conditional && !frame.afterCondition);
      if (ignores(frame) || isComparisonOperand(text, index, end)) {
        // Not a class list: drop it and anything collected inside it.
        scan.output.length = outputLength;
        scan.strings.length = stringsLength;
      }
      index = end;
    } else if (character === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 1;
    } else if (character === "/" && text[index + 1] === "/") {
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end;
    } else if (character === "(" || character === "[" || character === "{") {
      frames.push(openFrame(text, index, frame));
    } else if (character === ",") {
      frame.afterCondition = false;
      frame.value = false;
    } else if (character === ":" && frame.object) {
      frame.value = true;
    } else if (character === "?") {
      if (text[index + 1] === "." && !/\d/.test(text[index + 2] ?? "")) {
        index += 1; // Optional chaining.
      } else {
        frame.afterCondition = true;
        if (text[index + 1] === "?") index += 1;
      }
    } else if ((character === "&" || character === "|") && text[index + 1] === character) {
      frame.afterCondition = true;
      index += 1;
    }
  }
  return text.length;
}

function openFrame(text: string, index: number, parent: Frame): Frame {
  const character = text[index]!;
  const conditional = parent.conditional || parent.afterCondition;
  const ignored = ignores(parent);
  const before = text.slice(Math.max(0, index - 64), index).replace(/\s+$/, "");
  const callee = /[\w$.]+$/.exec(before)?.[0];
  const isKeyword = callee !== undefined && keywords.has(callee);
  const follows = (callee !== undefined && !isKeyword) || /[)\]}]$/.test(before);
  const frame = { afterCondition: false, object: false, value: false };

  if (character === "{") {
    // Object literal or function body: its strings apply only conditionally.
    return { ...frame, closer: "}", conditional: true, ignored, object: true };
  }
  if (character === "[") {
    // `x[...]` reads a member; otherwise it is an array of classes.
    return { ...frame, closer: "]", conditional: conditional || follows, ignored: ignored || follows };
  }
  if (!follows) return { ...frame, closer: ")", conditional, ignored };
  // A call: only class helpers take classes, wherever they are called from.
  const helper = classHelpers.has(callee?.split(".").pop() ?? "");
  return { ...frame, closer: ")", conditional: conditional || !helper, ignored: !helper };
}

/** `status === "ready"`, `"a" in x`, `case "b":`: the string is compared, not used as classes. */
function isComparisonOperand(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 16), start);
  const after = text.slice(end + 1, end + 16);
  return (
    /(?:[=!]==?|<=?|(?<!=)>=?|\bcase)\s*$/.test(before) ||
    /^\s*(?:[=!]==?|[<>]=?|in\b|instanceof\b)/.test(after)
  );
}

/**
 * Scans a string literal and collects its classes. A `markup` string is the
 * value of an HTML-like attribute, which may hold template syntax.
 */
function scanString(scan: Scan, opening: number, unconditional: boolean, markup = false): number {
  const { text } = scan;
  const quote = text[opening]!;
  const group = scan.strings.length;
  const string: ClassString = { start: opening, close: text.length, quote, unconditional };
  if (scan.outer) string.outer = scan.outer;
  if (/\+\s*$/.test(text.slice(Math.max(0, opening - 32), opening))) string.joinedBefore = true;
  scan.strings.push(string);
  let chunkStart = opening + 1;
  let gluedStart = string.joinedBefore === true;
  // Inside the brackets of an arbitrary value, a lone brace is part of the class.
  let brackets = 0;

  for (let index = opening + 1; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\") {
      index += 1;
      continue;
    }
    const literal = quote === "`" && character === "$" && text[index + 1] === "{";
    if (literal || (markup && startsTemplate(text, index, brackets === 0))) {
      tokenize(scan, chunkStart, index, group, gluedStart, true);
      index = literal ? scanExpression(scan, index + 2, "}", unconditional) : templateEnd(scan, index, quote);
      chunkStart = index + 1;
      gluedStart = true;
      continue;
    }
    if (markup && character === "[") brackets += 1;
    else if (markup && character === "]" && brackets > 0) brackets -= 1;
    if (character === quote) {
      string.close = index;
      if (/^\s*\+/.test(text.slice(index + 1, index + 33))) string.joinedAfter = true;
      tokenize(scan, chunkStart, index, group, gluedStart, string.joinedAfter === true);
      return index;
    }
  }

  return text.length;
}

/** Delimited template syntax: Angular, Handlebars, Jinja, Liquid, Blade, ERB, EJS, PHP. */
const templateDelimiters: [string, string][] = [["{{", "}}"], ["{%", "%}"], ["{#", "#}"], ["<%", "%>"], ["<?", "?>"]];

/** Whether template syntax starts at `index`. A lone `{` counts only when `brace` is set. */
function startsTemplate(text: string, index: number, brace: boolean): boolean {
  if (brace && text[index] === "{") return true;
  return templateDelimiters.some(([open]) => text.startsWith(open, index));
}

/**
 * Returns the offset of the last character of the template syntax starting at
 * `index` of a markup attribute value. Delimited syntax is skipped whole; a
 * lone `{` starts a Svelte expression (or `${…}` in a lit template), whose
 * strings are scanned like those of any expression.
 */
function templateEnd(scan: Scan, index: number, quote: string): number {
  const { text } = scan;
  for (const [open, close] of templateDelimiters) {
    if (!text.startsWith(open, index)) continue;
    const end = text.indexOf(close, index + open.length);
    const quoteAt = text.indexOf(quote, index + open.length);
    // Unterminated before the attribute's closing quote: it runs up to the quote.
    if (end === -1 || (quoteAt !== -1 && quoteAt < end)) return (quoteAt === -1 ? text.length : quoteAt) - 1;
    return end + close.length - 1;
  }
  // Unclosed, it ends at the attribute's quote, which then closes the value.
  scan.outer = quote;
  const end = scanExpression(scan, index + 1, "}", false);
  return text[end] === "}" ? end : end - 1;
}

/**
 * Collects the classes of a chunk of a string. A token glued to an
 * interpolation or a concatenation (`p-${size}`, `"btn-" + variant`) is only a
 * part of a class built at runtime, so it is skipped.
 */
function tokenize(scan: Scan, start: number, end: number, group: number, gluedStart: boolean, gluedEnd: boolean): void {
  const value = scan.text.slice(start, end);
  for (const token of value.matchAll(/\S+/g)) {
    const tokenStart = start + (token.index ?? 0);
    const tokenEnd = tokenStart + token[0].length;
    if ((gluedStart && tokenStart === start) || (gluedEnd && tokenEnd === end)) continue;
    scan.output.push({ value: token[0], start: tokenStart, end: tokenEnd, group });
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
