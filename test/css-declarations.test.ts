import { describe, expect, it } from "vitest";
import {
  arbitraryValue,
  declarationsFromCss,
  declarationsSignature,
  joinCandidate,
  parseDeclarations,
  splitCandidate
} from "../src/css-declarations.js";

const lookup = (name: string): string | undefined => ({ "--spacing": "0.25rem" })[name];

describe("declarationsFromCss", () => {
  it("collects nested declarations and skips @property rules", () => {
    const css = `@media (hover: hover) {
  .hover\\:p-4:hover {
    padding: calc(var(--spacing) * 4) !important;
  }
}
@property --tw-border-style {
  syntax: "*";
  initial-value: solid;
}`;
    expect(declarationsFromCss(css)).toEqual([
      { property: "padding", value: "calc(var(--spacing) * 4)" }
    ]);
  });
});

describe("parseDeclarations", () => {
  it("parses declarations, ignoring comments and semicolons inside values", () => {
    expect(parseDeclarations("padding: 1rem /* 16px */; background: url('a;b.png');")).toEqual({
      declarations: [
        { property: "padding", value: "1rem" },
        { property: "background", value: "url('a;b.png')" }
      ]
    });
  });

  it("rejects text without a property", () => {
    expect(parseDeclarations("garbage")).toHaveProperty("error");
  });

  it("lowercases property names except custom ones", () => {
    expect(parseDeclarations("COLOR: Red; --myVar: 1px")).toEqual({
      declarations: [
        { property: "color", value: "Red" },
        { property: "--myVar", value: "1px" }
      ]
    });
  });
});

describe("declarationsSignature", () => {
  const signature = (text: string): string => {
    const parsed = parseDeclarations(text);
    if ("error" in parsed) throw new Error(parsed.error);
    return declarationsSignature(parsed.declarations, lookup);
  };

  it("treats equivalent lengths as equal", () => {
    expect(signature("padding: calc(var(--spacing) * 6)")).toBe(signature("padding: 24px"));
    expect(signature("padding: 1.5rem; margin: 0rem")).toBe(signature("margin: 0; padding: 24px"));
    expect(signature("padding: 1rem")).not.toBe(signature("padding: 1.5rem"));
  });

  it("ignores the case of keywords, colors and functions", () => {
    expect(signature("DISPLAY: GRID; color: #FFF")).toBe(signature("display: grid; color: #fff"));
    expect(signature("background-image: URL( /a.png )")).toBe(signature("background-image: url(/a.png)"));
  });

  it.each([
    ["content: 'OK'", "content: 'ok'"],
    ['font-feature-settings: "SS01"', 'font-feature-settings: "ss01"'],
    ["background-image: url(/Hero.png)", "background-image: url(/hero.png)"],
    ["color: var(--Brand)", "color: var(--brand)"],
    ["--myVar: 1px", "--myvar: 1px"],
    ["--my-var: Foo", "--my-var: foo"]
  ])("keeps the case of strings, URLs and custom properties: %s", (written, changed) => {
    expect(signature(written)).not.toBe(signature(changed));
  });
});

describe("candidate parts", () => {
  it.each(["p-4", "md:hover:p-4", "p-4!", "!p-4", "[&:nth-child(2)]:p-4", "data-[a=b:c]:p-4"])(
    "round-trips %s",
    (candidate) => expect(joinCandidate(splitCandidate(candidate))).toBe(candidate)
  );

  it("separates variants from the utility", () => {
    expect(splitCandidate("md:hover:bg-[url(a:b)]!")).toEqual({
      variants: "md:hover:",
      base: "bg-[url(a:b)]",
      important: "suffix"
    });
  });

  it("encodes arbitrary values", () => {
    expect(arbitraryValue("repeat(4, 1fr) my_name")).toBe("repeat(4,_1fr)_my\\_name");
  });
});
