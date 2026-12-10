import { describe, expect, it } from "vitest";
import { extractClassAttributes, extractClassCandidates, findClassAttributeAround } from "../src/extractor.js";

const values = (source: string): string[] =>
  extractClassCandidates(source).map((candidate) => candidate.value);

describe("extractClassCandidates", () => {
  it.each([
    ['<div class="flex p-4"></div>', ["flex", "p-4"]],
    ['const node = <div className="hover:bg-red-500" />', ["hover:bg-red-500"]],
    ['<template><div :class="[active ? \'block\' : \'hidden\']" /></template>', ["block", "hidden"]],
    ['<div class:active class="grid"></div>', ["grid"]]
  ])("extracts classes from supported templates", (source, expected) => {
    expect(values(source)).toEqual(expected);
  });

  it("extracts static branches and template chunks", () => {
    const source =
      "<div className={`flex ${active ? 'bg-red-500' : 'bg-blue-500'} ${dynamic}`} />";
    expect(values(source)).toEqual(["flex", "bg-red-500", "bg-blue-500"]);
  });

  it("returns exact source offsets", () => {
    const source = '<div class="flex typo-class">';
    const candidate = extractClassCandidates(source)[1]!;
    expect(source.slice(candidate.start, candidate.end)).toBe("typo-class");
  });

  it("marks the attribute's first unconditional string for new classes", () => {
    const empty = '<div class=""></div>';
    const [plain] = extractClassAttributes(empty);
    expect(plain!.strings[plain!.target!]!.close).toBe(empty.indexOf('""') + 1);

    const source = "<div className={`p-4 ${active ? 'a' : 'b'}`} />";
    const [attribute] = extractClassAttributes(source);
    expect(attribute!.candidates.map((c) => [c.value, c.group])).toEqual([
      ["p-4", 0],
      ["a", 1],
      ["b", 2]
    ]);
    expect(attribute!.strings.map((s) => s.unconditional)).toEqual([true, false, false]);
    expect(attribute!.target).toBe(0);
    expect(attribute!.strings[0]!.close).toBe(source.lastIndexOf("`"));
  });

  it.each([
    ["<div className={`p-${size} flex`} />", ["flex"]],
    ["<div className={`text-${color}-500 ${a}-${b}`} />", []],
    ['<div className={"btn btn-" + variant} />', ["btn"]],
    ['<div className={variant + "-lg p-4"} />', ["p-4"]],
    ['<div className={"p-4 " + extra} />', ["p-4"]]
  ])("skips parts of classes built at runtime: %s", (source, expected) => {
    expect(values(source)).toEqual(expected);
  });

  it.each([
    ['<Button className={buttonVariants({ variant: "ghost", size: "sm" })} />', []],
    ['<Button className={cn(buttonVariants({ variant: "outline" }), "w-full")} />', ["w-full"]],
    ['<div className={getStatusClass("active")} />', []],
    ['<div className={clsx({ "p-4": isOn, "m-2": "yes" })} />', ["p-4", "m-2"]],
    ['<div className={wrap(cn("p-4", on && "flex"))} />', ["p-4", "flex"]],
    ['<div className={["p-4", on && "flex"].join(" ")} />', ["p-4", "flex"]]
  ])("reads only strings that name classes: %s", (source, expected) => {
    expect(values(source)).toEqual(expected);
  });

  it.each([
    [`<div class="card {active ? 'bg-red-500' : ''} p-4"></div>`, ["card", "bg-red-500", "p-4"]],
    [`<div class="btn-{variant} flex"></div>`, ["flex"]],
    [`<div class="btn {{ extra }} p-2"></div>`, ["btn", "p-2"]],
    [`<div class="btn {% if a %}active{% endif %}"></div>`, ["btn"]],
    [`<div class="{{- size -}}:p-2 <%= extra %> <?= $more ?> m-1"></div>`, ["m-1"]],
    [`<div class="[&>*]:p-4 content-['{']"></div>`, ["[&>*]:p-4", "content-['{']"]],
    [`<div class="bg-[{{ color }}] p-4"></div>`, ["p-4"]],
    ["html`<div class=\"card ${active ? 'on' : ''}\">`", ["card", "on"]]
  ])("skips template syntax in attribute values: %s", (source, expected) => {
    expect(values(source)).toEqual(expected);
  });

  it("ends an unclosed expression in an attribute value at the attribute's quote", () => {
    const source = `<div class="card {active ? 'on'"></div><p class="m-2"></p>`;
    expect(values(source)).toEqual(["card", "on", "m-2"]);
  });

  it.each([
    ['<div className={status === "ready" ? "flex" : "hidden"} />', ["flex", "hidden"]],
    ["<div className={'idle' !== status && 'opacity-50'} />", ["opacity-50"]],
    ['<div className={cn("p-4", size > "md" && "text-lg")} />', ["p-4", "text-lg"]],
    ['<div className={styles["card"]} />', []],
    ['<div :class="{ \'font-bold\': kind == \'title\' }" />', ["font-bold"]],
    ["<div className={/* it's */ 'flex'} />", ["flex"]]
  ])("skips strings that are compared or used as keys: %s", (source, expected) => {
    expect(values(source)).toEqual(expected);
  });

  it("finds the attribute whose name or value covers an offset", () => {
    const source = '<div class=""></div>\n<p>text</p>\n<b className={cn("flex", on && "p-4")}>bold</b>';
    const at = (marker: string, shift = 0): string | undefined =>
      findClassAttributeAround(source, source.indexOf(marker) + shift)?.name;
    expect(at("<p>")).toBeUndefined();
    expect(at("class=")).toBe("class");
    expect(at('""', 1)).toBe("class");
    expect(at("className")).toBe("className");
    expect(at('"p-4")', 5)).toBe("className");
    expect(at("bold")).toBeUndefined();
  });

  it.each([
    ['<div className={cond ? "flex" : "hidden"} />', undefined],
    ['<div className={cond && "flex"} />', undefined],
    ['<div className={{ flex: cond }["flex"]} />', undefined],
    ['<div className={getClasses("primary")} />', undefined],
    ['<div className={wrap(cn("p-4"))} />', undefined],
    ['<div className={["p-4", on && "flex"].join(" ")} />', "p-4"],
    ['<div className={cn(cond && "flex", "p-4")} />', "p-4"],
    ['<div className={clsx(["m-2", { "p-4": cond }])} />', "m-2"],
    ['<div className={"base " + (cond ? "a" : "b")} />', "base"],
    ['<div className={"btn-" + variant} />', "btn-"],
    ['<div className={size + "-" + tone} />', undefined],
    ["<div :class=\"['grid', cond ? 'a' : 'b']\" />", "grid"]
  ])("finds the string where classes always apply: %s", (source, expected) => {
    const [attribute] = extractClassAttributes(source);
    const target = attribute!.target === undefined ? undefined : attribute!.strings[attribute!.target];
    expect(target && source.slice(target.start + 1, target.close).trim()).toBe(expected);
  });
});
