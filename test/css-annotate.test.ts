import { describe, expect, it } from "vitest";
import { annotateCss, evaluateCalc, resolveVariables } from "../src/css-annotate.js";

const theme: Record<string, string> = {
  "--spacing": "0.25rem",
  "--color-brand": "#6d28d9",
  "--text-lg": "1.125rem",
  "--text-lg--line-height": "calc(1.75 / 1.125)"
};
const lookup = (name: string): string | undefined => theme[name];

describe("resolveVariables", () => {
  it("substitutes theme values and falls back when a variable is unknown", () => {
    expect(resolveVariables("calc(var(--spacing) * 4)", lookup)).toBe("calc(0.25rem * 4)");
    expect(resolveVariables("var(--tw-leading, var(--text-lg--line-height))", lookup))
      .toBe("calc(1.75 / 1.125)");
    expect(resolveVariables("var(--tw-unknown)", lookup)).toBe("var(--tw-unknown)");
  });
});

describe("evaluateCalc", () => {
  it.each([
    ["calc(0.25rem * 4)", "1rem"],
    ["calc(0.25rem * -2)", "-0.5rem"],
    ["calc(1.75 / 1.125)", "1.5556"],
    ["calc(1rem + 2rem)", "3rem"],
    ["calc(100% - 1rem)", undefined],
    ["1rem", undefined]
  ])("%s → %s", (input, expected) => {
    expect(evaluateCalc(input)).toBe(expected);
  });
});

describe("annotateCss", () => {
  it("adds resolved values to declarations", () => {
    const css = [
      ".p-4 {",
      "  padding: calc(var(--spacing) * 4);",
      "  color: var(--color-brand);",
      "  display: flex;",
      "  font-size: 0.875rem;",
      "}"
    ].join("\n");
    expect(annotateCss(css, lookup)).toBe([
      ".p-4 {",
      "  padding: calc(var(--spacing) * 4) /* 1rem = 16px */;",
      "  color: var(--color-brand) /* #6d28d9 */;",
      "  display: flex;",
      "  font-size: 0.875rem /* 14px */;",
      "}"
    ].join("\n"));
  });
});
