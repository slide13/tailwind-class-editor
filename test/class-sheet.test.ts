import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createSlots,
  escapeClassName,
  formatSelector,
  parseSelector,
  parseSheet,
  planSync,
  renderSheet,
  type Slot
} from "../src/class-sheet.js";
import { TailwindContext } from "../src/tailwind-context.js";

describe("selectors", () => {
  it.each(["p-4", "md:hover:p-4", "w-1/2", "p-2.5", "-mt-4", "bg-[#123456]", "2xl:p-4", "p-4!", "[display:grid]"])(
    "round-trips %s",
    (value) => expect(parseSelector(formatSelector([value]))).toEqual([value])
  );

  it("escapes like CSS", () => {
    expect(escapeClassName("md:p-2.5")).toBe("md\\:p-2\\.5");
    expect(escapeClassName("2xl:p-4")).toBe("\\32 xl\\:p-4");
  });

  it.each(["\\110000", "\\0", "\\d800", "\\ffffff"])("reads the escape %s as U+FFFD, as CSS does", (escape) => {
    expect(parseSelector(`.a${escape} b`)).toEqual(["a�b"]);
    expect(parseSheet(`.${escape} {}`)).toBeDefined();
  });

  it("accepts unescaped Tailwind syntax", () => {
    expect(parseSelector(".md:hover:p-4")).toEqual(["md:hover:p-4"]);
    expect(parseSelector(".w-1/2.p-2.5")).toEqual(["w-1/2", "p-2.5"]);
    expect(parseSelector(".bg-[url(a.png)].grid-cols-[repeat(2,1fr)]")).toEqual([
      "bg-[url(a.png)]",
      "grid-cols-[repeat(2,1fr)]"
    ]);
    expect(parseSelector(".p-[1rem")).toBeUndefined();
  });

  it("reads compound selectors and rejects others", () => {
    expect(parseSelector(".grid.gap-4")).toEqual(["grid", "gap-4"]);
    expect(parseSelector(".p-")).toEqual(["p-"]);
    expect(parseSelector("div")).toBeUndefined();
    expect(parseSelector(".a .b")).toBeUndefined();
    expect(parseSelector(".")).toBeUndefined();
  });
});

describe("parseSheet", () => {
  it("returns rules with offsets, ignoring comments", () => {
    const text = "/* header { } */\n\n.p-4 {\n  padding: 1rem;\n}\n\n.flex {}\n";
    const rules = parseSheet(text)!;
    expect(rules.map((rule) => rule.classes)).toEqual([["p-4"], ["flex"]]);
    expect(text.slice(rules[0]!.selectorStart, rules[0]!.selectorEnd)).toBe(".p-4");
    expect(rules[0]!.body).toBe("\n  padding: 1rem;\n");
  });

  it("accepts rules without a selector", () => {
    const text = ".p-4 {}\n{ margin-top: 8px; }";
    const rule = parseSheet(text)![1]!;
    expect(rule.classes).toBeUndefined();
    expect(rule.selectorStart).toBe(text.lastIndexOf("{"));
    expect(rule.selectorEnd).toBe(rule.selectorStart);
  });

  it.each([".p-4 { padding: 1rem;", ".p-4 { a { } }", "stray", ".p-4 {} }", "/* open"])(
    "is undefined while malformed: %s",
    (text) => expect(parseSheet(text)).toBeUndefined()
  );
});

describe("planSync", () => {
  let directory: string;
  let context: TailwindContext;

  beforeAll(async () => {
    directory = await mkdtemp(join(process.cwd(), ".tailwind-class-editor-test-"));
    const stylesheet = join(directory, "app.css");
    await writeFile(stylesheet, `@import "tailwindcss"; @theme { --color-brand: #123456; }`);
    context = await TailwindContext.create(stylesheet);
  }, 20000);

  afterAll(() => rm(directory, { recursive: true, force: true }));

  const sheetFor = (slots: Slot[]): string => renderSheet("header", slots, context).text;
  const plan = (slots: Slot[], text: string) => planSync(parseSheet(text)!, slots, context);

  it("renders one rule per distinct class with readable values", () => {
    const slots = createSlots(["p-4", "md:flex", "group", "typo", "p-4"], context);
    expect(sheetFor(slots)).toBe(
      "/* header */\n\n" +
        ".p-4 {\n  padding: 1rem;\n}\n\n" +
        ".md\\:flex {\n  display: flex;\n}\n\n" +
        ".group {\n  /* marker class for group and peer variants, no CSS of its own */\n}\n\n" +
        ".typo {\n  /* unknown Tailwind CSS class */\n}\n"
    );
  });

  it("does nothing while the sheet is unchanged", () => {
    const slots = createSlots(["p-4", "flex", "typo"], context);
    expect(plan(slots, sheetFor(slots))).toMatchObject({ pending: false, source: [], sheet: [] });
  });

  it("rewrites a class from edited values and renames its selector", () => {
    const slots = createSlots(["md:p-4", "flex"], context);
    const text = sheetFor(slots).replace("padding: 1rem", "padding: 24px");
    const result = plan(slots, text);
    expect(result).toMatchObject({
      pending: false,
      source: [{ kind: "replace", from: ["md:p-4"], to: ["md:p-6"] }],
      sheet: [{ text: ".md\\:p-6" }]
    });
  });

  it("turns one rule into several classes", () => {
    const slots = createSlots(["flex"], context);
    const text = sheetFor(slots).replace("display: flex;", "display: grid; gap: 1rem;");
    expect(plan(slots, text)).toMatchObject({
      source: [{ kind: "replace", from: ["flex"], to: ["grid", "gap-4"] }],
      sheet: [{ text: ".grid.gap-4" }]
    });
  });

  it("swaps the class and refreshes values when the selector is renamed", () => {
    const slots = createSlots(["p-4", "flex"], context);
    const text = sheetFor(slots).replace(".p-4 {", ".p-8 {");
    expect(plan(slots, text)).toMatchObject({
      source: [{ kind: "replace", from: ["p-4"], to: ["p-8"] }],
      sheet: [{ text: "\n  padding: 2rem;\n" }]
    });
  });

  it("waits while a selector or a value is being typed", () => {
    const slots = createSlots(["p-4"], context);
    expect(plan(slots, sheetFor(slots).replace(".p-4 {", ".p- {"))).toEqual({ pending: true });
    expect(plan(slots, sheetFor(slots).replace("padding: 1rem;", "paddi"))).toEqual({ pending: true });
  });

  it("keeps the class while its body is empty", () => {
    const slots = createSlots(["p-4"], context);
    expect(plan(slots, sheetFor(slots).replace("padding: 1rem;", ""))).toMatchObject({ source: [] });
  });

  it("removes deleted rules and appends new ones", () => {
    const slots = createSlots(["p-4", "flex"], context);
    const removed = sheetFor(slots).replace(".flex {\n  display: flex;\n}\n", "");
    expect(plan(slots, removed)).toMatchObject({ source: [{ kind: "remove", from: ["flex"] }] });

    const added = `${sheetFor(slots)}\n.mt-2 {}\n`;
    expect(plan(slots, added)).toMatchObject({
      source: [{ kind: "append", to: ["mt-2"] }],
      sheet: [{ text: "\n  margin-top: 0.5rem;\n" }]
    });
  });

  it("names new rules by their declarations", () => {
    const slots = createSlots(["p-4"], context);
    const unnamed = `${sheetFor(slots)}\n{ margin-top: 8px; }\n`;
    const result = plan(slots, unnamed);
    expect(result).toMatchObject({
      source: [{ kind: "append", to: ["mt-2"] }],
      sheet: [{ text: ".mt-2 " }]
    });

    const placeholder = `${sheetFor(slots)}\n.new { display: grid; gap: 1rem }\n`;
    expect(plan(slots, placeholder)).toMatchObject({
      source: [{ kind: "append", to: ["grid", "gap-4"] }],
      sheet: [{ text: ".grid.gap-4" }]
    });
  });

  it("keeps syncing other rules while a new rule is incomplete", () => {
    const slots = createSlots(["p-4"], context);
    const text = `${sheetFor(slots).replace("padding: 1rem", "padding: 2rem")}\n.mt- {}\n`;
    expect(plan(slots, text)).toMatchObject({
      source: [{ kind: "replace", from: ["p-4"], to: ["p-8"] }]
    });
  });

  it("adds several new classes in rule order", () => {
    const slots = createSlots(["p-4"], context);
    const text = `${sheetFor(slots)}\n.md:flex {}\n.text-brand {}\n`;
    expect(plan(slots, text)).toMatchObject({
      source: [
        { kind: "append", to: ["md:flex"] },
        { kind: "append", to: ["text-brand"] }
      ],
      sheet: [{ text: "\n  display: flex;\n" }, { text: "\n  color: #123456;\n" }]
    });
  });

  it("replaces an unknown class once declarations are typed into it", () => {
    const slots = createSlots(["typo"], context);
    const text = sheetFor(slots).replace("/* unknown Tailwind CSS class */", "display: none;");
    expect(plan(slots, text)).toMatchObject({
      source: [{ kind: "replace", from: ["typo"], to: ["hidden"] }]
    });
  });
});
