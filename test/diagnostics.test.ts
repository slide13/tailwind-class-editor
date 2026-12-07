import { describe, expect, it } from "vitest";
import { validateText } from "../src/diagnostics.js";
import type { CandidateValidator } from "../src/tailwind-context.js";

describe("validateText", () => {
  const validator: CandidateValidator = {
    isValid: (candidate) => ["flex", "hover:flex", "bg-[#123456]"].includes(candidate)
  };

  it("reports unknown classes with their exact range", () => {
    const source = '<div class="flex typo hover:flex">';
    const issues = validateText(source, validator);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      value: "typo",
      code: "unknown-tailwind-class"
    });
    expect(source.slice(issues[0]!.start, issues[0]!.end)).toBe("typo");
  });

  it("accepts variants and arbitrary values delegated to Tailwind", () => {
    expect(validateText('<div class="hover:flex bg-[#123456]">', validator)).toEqual([]);
  });
});
