import ts from "typescript";
import { describe, expect, it } from "vitest";
import { applyEdits, attributeEdits } from "../src/attribute-edits.js";
import type { SourceOperation } from "../src/class-sheet.js";
import { extractClassAttributes } from "../src/extractor.js";

function edit(source: string, operations: SourceOperation[]): { text: string; respelled: boolean } {
  const [attribute] = extractClassAttributes(source);
  const { edits, respelled } = attributeEdits(source, attribute!, operations);
  return { text: applyEdits(source, edits), respelled };
}

function syntaxErrors(code: string): string[] {
  const output = ts.transpileModule(code, {
    fileName: "component.tsx",
    reportDiagnostics: true,
    compilerOptions: { jsx: ts.JsxEmit.Preserve }
  });
  return (output.diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

const add = (...classes: string[]): SourceOperation[] => [{ kind: "append", to: classes }];

describe("attributeEdits: where classes are added", () => {
  it("refuses to add into a ternary and leaves the condition alone", () => {
    const source = 'const a = <div className={status === "ready" ? "flex" : "hidden"} />;';
    expect(() => edit(source, add("p-4"))).toThrow(/p-4 was not added: every string in className/);
  });

  it.each([
    ['const a = <div className={cn("p-2", active && "flex")} />;', 'const a = <div className={cn("p-2 p-4", active && "flex")} />;'],
    ['const a = <div className={cn(active && "flex", "")} />;', 'const a = <div className={cn(active && "flex", "p-4")} />;'],
    ["const a = <div className={`m-1 ${active ? 'a' : 'b'}`} />;", "const a = <div className={`m-1 p-4 ${active ? 'a' : 'b'}`} />;"],
    ["const a = <div className={`${base}`} />;", "const a = <div className={`${base} p-4`} />;"]
  ])("adds to the string that always applies: %s", (source, expected) => {
    const result = edit(source, add("p-4"));
    expect(result.text).toBe(expected);
    expect(syntaxErrors(result.text)).toEqual([]);
  });

  it.each([
    ["const a = <div className={`m-${size}`} />;", "const a = <div className={`m-${size} p-4`} />;"],
    ["const a = <div className={`flex m-${size}`} />;", "const a = <div className={`flex p-4 m-${size}`} />;"],
    ['const a = <div className={"btn-" + variant} />;', 'const a = <div className={"p-4 btn-" + variant} />;'],
    ['const a = <div className={"btn btn-" + variant} />;', 'const a = <div className={"btn p-4 btn-" + variant} />;'],
    ['const a = <div className={variant + "-lg"} />;', 'const a = <div className={variant + "-lg p-4"} />;']
  ])("keeps classes built at runtime whole: %s", (source, expected) => {
    const result = edit(source, add("p-4"));
    expect(result.text).toBe(expected);
    expect(syntaxErrors(result.text)).toEqual([]);
  });

  it.each([
    [`<div class="card {active ? 'on' : ''}"></div>`, `<div class="card p-4 {active ? 'on' : ''}"></div>`],
    [`<div class="btn-{variant}"></div>`, `<div class="btn-{variant} p-4"></div>`],
    [`<div class="{{ extra }}"></div>`, `<div class="{{ extra }} p-4"></div>`]
  ])("keeps template syntax in attribute values whole: %s", (source, expected) => {
    expect(edit(source, add("p-4")).text).toBe(expected);
  });

  it("refuses to add into a string joined to other text on both sides", () => {
    const source = 'const a = <div className={size + "-" + tone} />;';
    expect(() => edit(source, add("p-4"))).toThrow(/p-4 was not added: the strings in className .* joined to other text/);
  });

  it("still edits classes in conditional branches", () => {
    const source = 'const a = <div className={status === "ready" ? "flex" : "hidden"} />;';
    const result = edit(source, [{ kind: "replace", from: ["flex"], to: ["grid"] }]);
    expect(result.text).toBe('const a = <div className={status === "ready" ? "grid" : "hidden"} />;');
  });
});

describe("attributeEdits: quotes", () => {
  it.each([
    // JSX attribute strings have no escapes: the quotes inside the class are swapped.
    ["JSX attribute", "const a = <div className='flex' />;", `const a = <div className='flex before:content-["OK"]' />;`],
    ["JSX attribute, double quotes", 'const a = <div className="flex" />;', `const a = <div className="flex before:content-['OK']" />;`],
    ["string in an expression", "const a = <div className={cn('flex', on && 'a')} />;", `const a = <div className={cn('flex before:content-["OK"]', on && 'a')} />;`],
    ["template literal", "const a = <div className={`flex ${x}`} />;", "const a = <div className={`flex before:content-['OK'] ${x}`} />;"]
  ])("keeps the source valid: %s", (_name, source, expected) => {
    const result = edit(source, add("before:content-['OK']"));
    expect(result.text).toBe(expected);
    expect(syntaxErrors(result.text)).toEqual([]);
    expect(result.respelled).toBe(source.includes("'flex"));
  });

  it("respells replaced classes too", () => {
    const source = "const a = <div className='flex' />;";
    const result = edit(source, [{ kind: "replace", from: ["flex"], to: ["after:content-['x']", "block"] }]);
    expect(result.text).toBe(`const a = <div className='after:content-["x"] block' />;`);
    expect(syntaxErrors(result.text)).toEqual([]);
  });

  it("refuses a class that fits neither quote", () => {
    const vue = `<div :class="['flex']"></div>`;
    expect(() => edit(vue, add("before:content-['OK']"))).toThrow(
      /cannot be written into the single-quoted, double-quoted attribute's string of :class/
    );
    const jsx = "const a = <div className='flex' />;";
    expect(() => edit(jsx, add(`before:content-['"']`))).toThrow(/single-quoted string of className/);
    expect(() => edit("const a = <div className={`flex`} />;", add("[content:'${x}']"))).toThrow(/template string/);
  });
});
