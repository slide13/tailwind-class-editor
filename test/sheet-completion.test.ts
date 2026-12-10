import { describe, expect, it } from "vitest";
import { selectorCompletionAt, variantPrefix } from "../src/sheet-completion.js";

const at = (text: string) => selectorCompletionAt(text.replace("|", ""), text.indexOf("|"));

describe("selectorCompletionAt", () => {
  it("completes a new rule after existing ones", () => {
    expect(at("/* h */\n.p-4 {\n  padding: 1rem;\n}\n\n.m|")).toMatchObject({
      token: "m",
      prefix: "",
      needsDot: false,
      needsBody: true
    });
  });

  it("offers a dot and body when nothing is typed yet", () => {
    expect(at(".p-4 {}\n\nmt|")).toMatchObject({ token: "mt", needsDot: true, needsBody: true });
  });

  it("keeps typed variants as prefix, escaped or not", () => {
    expect(at(".md:hover:p|")).toMatchObject({ token: "md:hover:p", prefix: "md:hover:", escaped: false });
    expect(at(".md\\:p| {}")).toMatchObject({ token: "md:p", prefix: "md:", escaped: true, needsBody: false });
  });

  it("reads an escape past the last code point as U+FFFD", () => {
    expect(at(".p\\110000|")).toMatchObject({ token: "p�", escaped: true });
  });

  it("replaces the whole class name when renaming", () => {
    const text = ".p-4 {\n}";
    const site = selectorCompletionAt(text, 3)!;
    expect(text.slice(site.start, site.end)).toBe("p-4");
    expect(site.needsBody).toBe(false);
  });

  it("completes the second class of a compound selector", () => {
    expect(at(".grid.ga| {}")).toMatchObject({ token: "ga", needsDot: false });
  });

  it("does not complete inside rule bodies or comments", () => {
    expect(at(".p-4 {\n  pad|\n}")).toBeUndefined();
    expect(at("/* com|ment */")).toBeUndefined();
    expect(at(".p-4 m|")).toBeUndefined();
  });
});

describe("variantPrefix", () => {
  it.each([
    ["p-4", ""],
    ["md:p", "md:"],
    ["[&:hover]:p", "[&:hover]:"],
    ["md:bg-[url(a:b)]", "md:"]
  ])("%s → %s", (token, prefix) => expect(variantPrefix(token)).toBe(prefix));
});
