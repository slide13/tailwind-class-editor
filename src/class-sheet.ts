/**
 * The editable "class sheet": one CSS rule per class of an attribute, e.g.
 *
 *   .md\:p-4 {
 *     padding: 1rem;
 *   }
 *
 * Editing a rule's declarations rewrites its class; renaming its selector
 * swaps the class and refreshes the declarations; deleting a rule removes the
 * class and adding one adds it. Everything here is editor-independent.
 */
import { parseDeclarations, type Declaration } from "./css-declarations.js";

/** A class (or classes, after one rule became several) shown as one rule. */
export interface Slot {
  classes: string[];
  /** Signature of the CSS those classes generate, to detect edits. */
  signature: string;
}

export interface ClassEngine {
  isValid(candidate: string): boolean;
  isMarker(candidate: string): boolean;
  editableDeclarations(candidate: string): Declaration[];
  signatureOfClasses(classes: string[]): string;
  signatureOfDeclarations(declarations: Declaration[]): string;
  rewriteClass(original: string, declarationsText: string): { classes: string[] } | { error: string };
}

export interface SheetRule {
  selectorStart: number;
  selectorEnd: number;
  /** Offsets of the text between `{` and `}`. */
  bodyStart: number;
  bodyEnd: number;
  /** Classes named by the selector, or undefined if it is not a class selector. */
  classes: string[] | undefined;
  body: string;
}

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export type SourceOperation =
  | { kind: "replace"; from: string[]; to: string[] }
  | { kind: "remove"; from: string[] }
  | { kind: "append"; to: string[] };

export type SyncPlan =
  | { pending: true }
  | { pending: false; slots: Slot[]; source: SourceOperation[]; sheet: TextEdit[] };

export function createSlots(values: string[], engine: ClassEngine): Slot[] {
  return [...new Set(values)].map((value) => ({
    classes: [value],
    signature: engine.signatureOfClasses([value])
  }));
}

export interface RenderedSheet {
  text: string;
  /** Offset of each slot's selector, for revealing it. */
  offsets: number[];
}

export function renderSheet(header: string, slots: Slot[], engine: ClassEngine): RenderedSheet {
  let text = `/* ${header} */\n`;
  const offsets: number[] = [];
  for (const slot of slots) {
    text += "\n";
    offsets.push(text.length);
    text += `${formatSelector(slot.classes)} {${renderBody(slot.classes, engine)}}\n`;
  }
  return { text, offsets };
}

export function renderBody(classes: string[], engine: ClassEngine): string {
  const declarations = classes.flatMap((value) => engine.editableDeclarations(value));
  if (declarations.length) {
    return `\n${declarations.map(({ property, value }) => `  ${property}: ${value};\n`).join("")}`;
  }
  const reason = classes.some((value) => engine.isMarker(value))
    ? "marker class for group and peer variants, no CSS of its own"
    : "unknown Tailwind CSS class";
  return `\n  /* ${reason} */\n`;
}

/**
 * Works out what an edit of the sheet means for the source and the sheet.
 *
 * Rules are matched to slots by selector. A rule whose selector no longer
 * matches takes over the next unmatched slot (a rename); further rules are new
 * classes, named by their selector or, failing that, by their declarations.
 */
export function planSync(rules: SheetRule[], slots: Slot[], engine: ClassEngine): SyncPlan {
  const used = new Set<number>();
  const matched = rules.map((rule) => {
    if (!rule.classes) return undefined;
    const key = rule.classes.join(" ");
    const index = slots.findIndex((slot, position) => !used.has(position) && slot.classes.join(" ") === key);
    if (index === -1) return undefined;
    used.add(index);
    return slots[index];
  });

  const freeSlots = slots.filter((_, index) => !used.has(index));
  const validSelector = (rule: SheetRule): rule is SheetRule & { classes: string[] } =>
    !!rule.classes?.length && rule.classes.every((value) => engine.isValid(value));

  // A renamed rule waits until its selector names valid classes, so that its
  // class is not dropped from the source while the new name is being typed.
  let renames = freeSlots.length;
  for (const [index, rule] of rules.entries()) {
    if (matched[index] || renames === 0) continue;
    renames -= 1;
    if (!validSelector(rule)) return { pending: true };
  }

  const nextSlots: Slot[] = [];
  const source: SourceOperation[] = [];
  const sheet: TextEdit[] = [];
  const rename = (rule: SheetRule, classes: string[]): void => {
    const selector = formatSelector(classes);
    const empty = rule.selectorStart === rule.selectorEnd;
    sheet.push({ start: rule.selectorStart, end: rule.selectorEnd, text: empty ? `${selector} ` : selector });
  };

  for (const [index, rule] of rules.entries()) {
    const slot = matched[index];
    if (slot) {
      const parsed = parseDeclarations(rule.body);
      if ("error" in parsed) return { pending: true };
      const signature = engine.signatureOfDeclarations(parsed.declarations);
      if (parsed.declarations.length === 0 || signature === slot.signature) {
        nextSlots.push(slot);
        continue;
      }
      const result = engine.rewriteClass(slot.classes[0] ?? "", rule.body);
      if ("error" in result || result.classes.length === 0) return { pending: true };
      nextSlots.push({ classes: result.classes, signature: engine.signatureOfClasses(result.classes) });
      if (result.classes.join(" ") !== slot.classes.join(" ")) {
        source.push({ kind: "replace", from: slot.classes, to: result.classes });
        rename(rule, result.classes);
      }
      continue;
    }

    const replaced = freeSlots.shift();
    let classes: string[];
    if (validSelector(rule)) {
      classes = rule.classes;
      const parsed = parseDeclarations(rule.body);
      const current = "error" in parsed ? undefined : engine.signatureOfDeclarations(parsed.declarations);
      if (current !== engine.signatureOfClasses(classes)) {
        sheet.push({ start: rule.bodyStart, end: rule.bodyEnd, text: renderBody(classes, engine) });
      }
    } else {
      // A new rule without a usable class name: derive it from its declarations.
      const parsed = parseDeclarations(rule.body);
      if ("error" in parsed || parsed.declarations.length === 0) continue;
      const result = engine.rewriteClass("", rule.body);
      if ("error" in result || result.classes.length === 0) continue;
      classes = result.classes;
      rename(rule, classes);
    }

    nextSlots.push({ classes, signature: engine.signatureOfClasses(classes) });
    source.push(replaced ? { kind: "replace", from: replaced.classes, to: classes } : { kind: "append", to: classes });
  }

  for (const slot of freeSlots) source.push({ kind: "remove", from: slot.classes });
  return { pending: false, slots: nextSlots, source, sheet };
}

/** Parses the sheet; undefined while it is not well-formed (e.g. mid-typing). */
export function parseSheet(text: string): SheetRule[] | undefined {
  // Blank comments out, keeping offsets.
  const source = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  if (/\/\*/.test(source)) return undefined;

  const rules: SheetRule[] = [];
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("{", index);
    const rest = open === -1 ? source.slice(index) : source.slice(index, open);
    if (open === -1) {
      if (rest.trim()) return undefined;
      break;
    }
    if (rest.includes("}")) return undefined;
    const close = source.indexOf("}", open + 1);
    if (close === -1 || source.slice(open + 1, close).includes("{")) return undefined;

    const leading = rest.length - rest.trimStart().length;
    let selectorStart = index + leading;
    let selectorEnd = index + rest.trimEnd().length;
    // `{ ... }` without a selector: a new rule named by its declarations.
    if (selectorEnd <= selectorStart) selectorStart = selectorEnd = open;
    rules.push({
      selectorStart,
      selectorEnd,
      bodyStart: open + 1,
      bodyEnd: close,
      classes: parseSelector(text.slice(selectorStart, selectorEnd)),
      body: text.slice(open + 1, close)
    });
    index = close + 1;
  }
  return rules;
}

export function formatSelector(classes: string[]): string {
  return classes.map((value) => `.${escapeClassName(value)}`).join("");
}

/**
 * The character of a CSS escape such as `\3a`, from its hex digits. As in
 * CSS, zero, a surrogate or a number past U+10FFFF stands for U+FFFD.
 */
export function escapedCharacter(hex: string): string {
  const code = parseInt(hex, 16);
  const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
  return String.fromCodePoint(valid ? code : 0xfffd);
}

/**
 * `.md\:p-4.grid` → ["md:p-4", "grid"]; undefined for anything that is not a
 * compound class selector. Unescaped Tailwind syntax is accepted too
 * (`.md:p-4`, `.w-1/2`, `.p-2.5`, `.bg-[url(a.png)]`).
 */
export function parseSelector(selector: string): string[] | undefined {
  const text = selector.trim();
  if (!text.startsWith(".")) return undefined;
  const classes: string[] = [];
  let value = "";
  let depth = 0;

  for (let index = 1; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === "\\") {
      const hex = /^[0-9a-fA-F]{1,6} ?/.exec(text.slice(index + 1));
      if (hex) {
        value += escapedCharacter(hex[0]);
        index += hex[0].length;
      } else if (index + 1 < text.length) {
        value += text[index + 1];
        index += 1;
      } else {
        return undefined;
      }
    } else if (/[\s{}]/.test(character)) {
      return undefined;
    } else if (character === "[" || character === "(") {
      depth += 1;
      value += character;
    } else if (character === "]" || character === ")") {
      depth -= 1;
      value += character;
    } else if (depth > 0) {
      value += character;
    } else if (character === "." && !(/\d$/.test(value) && /\d/.test(text[index + 1] ?? ""))) {
      if (!value) return undefined;
      classes.push(value);
      value = "";
    } else if (/[,>+~#]/.test(character)) {
      return undefined;
    } else {
      value += character;
    }
  }
  if (!value || depth !== 0) return undefined;
  classes.push(value);
  return classes;
}

export function escapeClassName(value: string): string {
  return [...value]
    .map((character, index) => {
      if (/[A-Za-z_\u0080-\uffff]/.test(character)) return character;
      if (/[0-9]/.test(character)) {
        const leading = index === 0 || (index === 1 && value[0] === "-");
        return leading ? `\\${character.codePointAt(0)!.toString(16)} ` : character;
      }
      if (character === "-") return character;
      return `\\${character}`;
    })
    .join("");
}
