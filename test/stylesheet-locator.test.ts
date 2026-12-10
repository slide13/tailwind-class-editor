import { describe, expect, it } from "vitest";
import { pickStylesheet, StylesheetLocator, type StylesheetSource } from "../src/stylesheet-locator.js";

function memorySource(files: Record<string, string>): StylesheetSource & { lists: number; reads: number } {
  const source = {
    lists: 0,
    reads: 0,
    list: async () => {
      source.lists++;
      return Object.keys(files);
    },
    read: async (file: string) => {
      source.reads++;
      const contents = files[file];
      if (contents === undefined) throw new Error(`${file} does not exist`);
      return contents;
    }
  };
  return source;
}

describe("pickStylesheet", () => {
  it("prefers a file importing tailwindcss over one that only declares @theme", async () => {
    const source = memorySource({
      "/w/tokens.css": "@theme { --color-brand: red; }",
      "/w/src/styles/app.css": '@import "tailwindcss";'
    });
    expect(await pickStylesheet(await source.list("/w"), source.read)).toBe("/w/src/styles/app.css");
  });

  it("falls back to a file with @theme or @utility", async () => {
    const source = memorySource({
      "/w/plain.css": "body { margin: 0 }",
      "/w/utilities.css": "@utility tab-4 { tab-size: 4; }"
    });
    expect(await pickStylesheet(await source.list("/w"), source.read)).toBe("/w/utilities.css");
  });

  it("tries shallower files first regardless of listing order", async () => {
    const source = memorySource({
      "/w/packages/docs/site.css": "@import 'tailwindcss';",
      "/w/app.css": "@import 'tailwindcss/theme';"
    });
    expect(await pickStylesheet(await source.list("/w"), source.read)).toBe("/w/app.css");
  });

  it("skips files that cannot be read and returns undefined without a match", async () => {
    const source = memorySource({ "/w/plain.css": "a { color: red }" });
    expect(await pickStylesheet(["/w/gone.css", "/w/plain.css"], source.read)).toBeUndefined();
  });
});

describe("StylesheetLocator", () => {
  it("searches each folder once, including when nothing is found", async () => {
    const found = memorySource({ "/w/app.css": '@import "tailwindcss";' });
    const locator = new StylesheetLocator(found);
    expect(await locator.locate("/w")).toBe("/w/app.css");
    expect(await locator.locate("/w")).toBe("/w/app.css");
    expect(found.lists).toBe(1);
    expect(found.reads).toBe(1);

    const missing = memorySource({ "/w/plain.css": "a {}" });
    const empty = new StylesheetLocator(missing);
    expect(await empty.locate("/w")).toBeUndefined();
    expect(await empty.locate("/w")).toBeUndefined();
    expect(missing.lists).toBe(1);
  });

  it("searches again after clear", async () => {
    const source = memorySource({ "/w/app.css": '@import "tailwindcss";' });
    const locator = new StylesheetLocator(source);
    await locator.locate("/w");
    locator.clear();
    await locator.locate("/w");
    expect(source.lists).toBe(2);
  });

  it("searches a folder again on refresh and tells whether the stylesheet changed", async () => {
    const files: Record<string, string> = { "/w/app.css": '@import "tailwindcss";', "/w/main.css": "a {}" };
    const source = memorySource(files);
    const locator = new StylesheetLocator(source);
    expect(await locator.locate("/w")).toBe("/w/app.css");
    expect(await locator.refresh("/w")).toBe(false);

    files["/w/app.css"] = "a {}";
    files["/w/main.css"] = '@import "tailwindcss";';
    expect(await locator.refresh("/w")).toBe(true);
    expect(await locator.locate("/w")).toBe("/w/main.css");
    expect(source.lists).toBe(3);
  });

  it("leaves a folder not searched yet on refresh", async () => {
    const source = memorySource({ "/w/app.css": '@import "tailwindcss";' });
    const locator = new StylesheetLocator(source);
    expect(await locator.refresh("/w")).toBe(false);
    expect(source.lists).toBe(0);
  });

  it("does not cache a failed search", async () => {
    let fail = true;
    const locator = new StylesheetLocator({
      list: async () => {
        if (fail) throw new Error("file system unavailable");
        return ["/w/app.css"];
      },
      read: async () => '@import "tailwindcss";'
    });
    await expect(locator.locate("/w")).rejects.toThrow("file system unavailable");
    fail = false;
    expect(await locator.locate("/w")).toBe("/w/app.css");
  });
});
