import { describe, expect, it } from "vitest";
import { extractClassAttributes, extractClassCandidates } from "../src/extractor.js";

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

  it("marks the attribute's first string for new classes", () => {
    const empty = '<div class=""></div>';
    expect(extractClassAttributes(empty)[0]!.insertAt).toBe(empty.indexOf('""') + 1);

    const source = "<div className={`p-4 ${active ? 'a' : 'b'}`} />";
    const [attribute] = extractClassAttributes(source);
    expect(attribute!.candidates.map((c) => [c.value, c.group])).toEqual([
      ["p-4", 0],
      ["a", 1],
      ["b", 2]
    ]);
    expect(attribute!.insertAt).toBe(source.lastIndexOf("`"));
  });
});
