import { describe, expect, it } from "vitest";
import { extractClassAttributes, findClassAttributeAt } from "../src/extractor.js";
import { renderAttributeCss } from "../src/hover.js";
import type { CandidateCssResolver } from "../src/tailwind-context.js";

const styles: Record<string, string> = {
  flex: ".flex {\n  display: flex;\n}",
  "p-4": ".p-4 {\n  padding: 1rem;\n}"
};
const resolver: CandidateCssResolver = {
  isValid: (candidate) => candidate in styles,
  toCss: (candidates) => candidates.map((candidate) => styles[candidate] ?? null)
};

describe("findClassAttributeAt", () => {
  const source = '<div id="x" className="flex p-4"></div>';
  const nameStart = source.indexOf("className");

  it("finds the attribute when the offset is on its name", () => {
    const attribute = findClassAttributeAt(source, nameStart + 3);
    expect(attribute?.name).toBe("className");
    expect(attribute?.candidates.map((candidate) => candidate.value)).toEqual(["flex", "p-4"]);
  });

  it("ignores offsets outside the attribute name", () => {
    expect(findClassAttributeAt(source, source.indexOf("flex"))).toBeUndefined();
    expect(findClassAttributeAt(source, source.indexOf("id"))).toBeUndefined();
  });

  it("reports name ranges for class, className and :class", () => {
    const text = '<a class="flex"/><b className={"p-4"}/><c :class="[\'flex\']"/>';
    expect(
      extractClassAttributes(text).map((a) => text.slice(a.nameStart, a.nameEnd))
    ).toEqual(["class", "className", ":class"]);
  });
});

describe("renderAttributeCss", () => {
  it("lists the CSS of every distinct class in source order", () => {
    const source = '<div class="p-4 flex group typo p-4">';
    const attribute = extractClassAttributes(source)[0]!;
    expect(renderAttributeCss(attribute, resolver)).toBe(
      [
        styles["p-4"],
        styles.flex,
        "/* group: marker class for group and peer variants, no CSS of its own */",
        "/* typo: unknown Tailwind CSS class */"
      ].join("\n\n")
    );
  });

  it("returns nothing for an empty attribute", () => {
    const attribute = extractClassAttributes('<div class="">')[0]!;
    expect(renderAttributeCss(attribute, resolver)).toBeUndefined();
  });
});
