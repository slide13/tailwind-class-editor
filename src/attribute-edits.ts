import type { SourceOperation, TextEdit } from "./class-sheet.js";
import { spellClassFor, type ClassAttribute, type ClassString } from "./extractor.js";

export interface AttributeEdits {
  edits: TextEdit[];
  /** Some class was written with its quotes swapped to fit its string. */
  respelled: boolean;
}

/**
 * Turns class operations into non-overlapping text edits of the attribute.
 * Throws, leaving the source alone, when a class cannot be written: there is
 * no string where an added class always applies, or the class contains the
 * quotes of the string it would go into.
 */
export function attributeEdits(
  text: string,
  attribute: ClassAttribute,
  operations: SourceOperation[]
): AttributeEdits {
  const tokens = attribute.candidates;
  const replacements: TextEdit[] = [];
  const deletions: [number, number][] = [];
  let respelled = false;

  const spell = (classes: string[], group: number | undefined): string[] =>
    classes.map((value) => {
      const string = group === undefined ? undefined : attribute.strings[group];
      if (!string) return value;
      const spelled = spellClassFor(value, string);
      if (spelled === undefined) {
        throw new Error(
          `${value} cannot be written into the ${describeQuote(string)} string of ${attribute.name}: ` +
            "with either kind of quote it would end the string. Edit the source instead."
        );
      }
      if (spelled !== value) respelled = true;
      return spelled;
    });

  const remove = (start: number, end: number): void => {
    let from = start;
    let to = end;
    while (/[ \t]/.test(text[to] ?? "")) to += 1;
    if (to === end) while (from > 0 && /[ \t]/.test(text[from - 1] ?? "")) from -= 1;
    deletions.push([from, to]);
  };

  const removed = new Set<string>();
  const replacedAt = new Map<number, { edit: TextEdit; group: number | undefined }>();
  for (const operation of operations) {
    if (operation.kind === "append") continue;
    const [first, ...rest] = operation.from;
    for (const token of tokens) {
      if (operation.kind === "replace" && token.value === first) {
        const edit = { start: token.start, end: token.end, text: spell(operation.to, token.group).join(" ") };
        replacements.push(edit);
        replacedAt.set(token.start, { edit, group: token.group });
      } else if (token.value === first || rest.includes(token.value)) {
        removed.add(token.value);
        remove(token.start, token.end);
      }
    }
  }

  // New classes go into the first string whose classes always apply (not into
  // a branch of a condition): after its last kept class, or into the string.
  const added = operations.flatMap((operation) => (operation.kind === "append" ? operation.to : []));
  if (added.length) {
    const target = attribute.target;
    const string = target === undefined ? undefined : attribute.strings[target];
    if (target === undefined || !string) {
      const reason = attribute.strings.some((candidate) => candidate.unconditional)
        ? `the strings in ${attribute.name} whose classes always apply are joined to other text on both sides`
        : `every string in ${attribute.name} applies its classes only under a condition`;
      throw new Error(
        `${added.join(" ")} was not added: ${reason}, so there is no place where a new class always applies. ` +
          "Add it in the source instead."
      );
    }
    const spelled = spell(added, target);
    const anchor = tokens.filter((token) => token.group === target && !removed.has(token.value)).pop();
    const replaced = anchor && replacedAt.get(anchor.start)?.edit;
    if (replaced) {
      replaced.text = [replaced.text, ...spelled].filter(Boolean).join(" ");
    } else if (anchor) {
      replacements.push({ start: anchor.end, end: anchor.end, text: ` ${spelled.join(" ")}` });
    } else if (string.joinedAfter) {
      // `"btn-" + variant`: what follows the string is unknown, so the classes go first.
      const after = text[string.start + 1] ?? "";
      const glue = /\s/.test(after) ? "" : " ";
      replacements.push({ start: string.start + 1, end: string.start + 1, text: `${spelled.join(" ")}${glue}` });
    } else {
      const before = text[string.close - 1] ?? "";
      const glue = string.close === string.start + 1 || /\s/.test(before) ? "" : " ";
      replacements.push({ start: string.close, end: string.close, text: `${glue}${spelled.join(" ")}` });
    }
  }

  // Merge deletions whose surrounding whitespace overlaps.
  deletions.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const deletion of deletions) {
    const last = merged[merged.length - 1];
    if (last && deletion[0] <= last[1]) last[1] = Math.max(last[1], deletion[1]);
    else merged.push([...deletion]);
  }

  return {
    edits: [...replacements, ...merged.map(([start, end]) => ({ start, end, text: "" }))],
    respelled
  };
}

/** Applies non-overlapping edits to a text. */
export function applyEdits(text: string, edits: TextEdit[]): string {
  return [...edits]
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text);
}

function describeQuote({ quote, outer }: ClassString): string {
  const own = quote === "`" ? "template" : quote === "'" ? "single-quoted" : "double-quoted";
  return outer ? `${own}, ${outer === "'" ? "single" : "double"}-quoted attribute's` : own;
}
