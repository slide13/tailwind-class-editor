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
});

describe("declarationsSignature", () => {
  it("treats equivalent lengths as equal", () => {
    const signature = (text: string): string => {
      const parsed = parseDeclarations(text);
      if ("error" in parsed) throw new Error(parsed.error);
      return declarationsSignature(parsed.declarations, lookup);
    };
    expect(signature("padding: calc(var(--spacing) * 6)")).toBe(signature("padding: 24px"));
    expect(signature("padding: 1.5rem; margin: 0rem")).toBe(signature("margin: 0; padding: 24px"));
    expect(signature("padding: 1rem")).not.toBe(signature("padding: 1.5rem"));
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
