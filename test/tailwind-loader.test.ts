import { readFile } from "node:fs/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TailwindContext } from "../src/tailwind-context.js";

const directories: string[] = [];
async function workspace(files: Record<string, string>, root = process.cwd()): Promise<string> {
  const directory = await mkdtemp(join(root, ".tailwind-class-editor-test-"));
  directories.push(directory);
  for (const [name, content] of Object.entries(files)) await writeFile(join(directory, name), content);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("Tailwind loading", () => {
  it("loads relative imports and CommonJS and ESM plugins", async () => {
    const directory = await workspace({
      "app.css": `@import "tailwindcss"; @import "./tokens.css"; @plugin "./cjs-plugin.cjs"; @plugin "./esm-plugin.mjs";`,
      "tokens.css": "@theme { --color-brand: #123456; }",
      "cjs-plugin.cjs": `module.exports = function ({ addUtilities }) { addUtilities({ ".from-cjs": { color: "red" } }); };`,
      "esm-plugin.mjs": `export default function ({ addUtilities }) { addUtilities({ ".from-esm": { color: "blue" } }); }`
    });
    const context = await TailwindContext.create(join(directory, "app.css"));
    expect(context.isValid("bg-brand")).toBe(true);
    expect(context.isValid("from-cjs")).toBe(true);
    expect(context.isValid("from-esm")).toBe(true);
    expect([...context.dependencies]).toEqual(
      expect.arrayContaining(
        ["app.css", "tokens.css", "cjs-plugin.cjs", "esm-plugin.mjs"].map((name) => join(directory, name))
      )
    );
  });

  const plugin = (name: string, prefix = ""): string =>
    `${prefix}export default function ({ addUtilities }) { addUtilities({ ".${name}": { color: "red" } }); }`;

  it("loads ES modules again after they change", async () => {
    const directory = await workspace({
      "package.json": `{ "type": "module" }`,
      "app.css": `@import "tailwindcss"; @plugin "./plugin.mjs"; @plugin "./plugin.js";`,
      "plugin.mjs": plugin("mjs-one"),
      "plugin.js": plugin("js-one")
    });
    const stylesheet = join(directory, "app.css");
    const first = await TailwindContext.create(stylesheet);
    expect([first.isValid("mjs-one"), first.isValid("js-one")]).toEqual([true, true]);

    await writeFile(join(directory, "plugin.mjs"), plugin("mjs-two"));
    await writeFile(join(directory, "plugin.js"), plugin("js-two"));
    const second = await TailwindContext.create(stylesheet);
    expect(["mjs-one", "js-one", "mjs-two", "js-two"].map((name) => second.isValid(name))).toEqual([
      false,
      false,
      true,
      true
    ]);
  });

  it("loads ES modules with top-level await", async () => {
    const wait = "await Promise.resolve();\n";
    const directory = await workspace({
      "package.json": `{ "type": "module" }`,
      "app.css": `@import "tailwindcss"; @plugin "./plugin.mjs"; @plugin "./plugin.js";`,
      "plugin.mjs": plugin("from-mjs", wait),
      "plugin.js": plugin("from-js", wait)
    });
    const context = await TailwindContext.create(join(directory, "app.css"));
    expect([context.isValid("from-mjs"), context.isValid("from-js")]).toEqual([true, true]);
  });

  it("falls back to bundled Tailwind stylesheets outside a project", async () => {
    const outside = await workspace({ "app.css": `@import "tailwindcss";` }, tmpdir());
    const stylesheet = join(outside, "app.css");
    await expect(TailwindContext.create(stylesheet)).rejects.toThrow();

    const root = join(process.cwd(), "node_modules/tailwindcss");
    const bundled = Object.fromEntries(
      await Promise.all(
        ["index.css", "theme.css", "preflight.css", "utilities.css"].map(
          async (name) => [name, await readFile(join(root, name), "utf8")] as const
        )
      )
    );
    const context = await TailwindContext.create(stylesheet, bundled);
    expect(context.isValid("p-4")).toBe(true);
    expect(context.toCss(["text-red-500"])[0]).toContain("oklch(");
  });
});
