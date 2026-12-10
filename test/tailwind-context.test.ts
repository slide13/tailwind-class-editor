import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TailwindContext } from "../src/tailwind-context.js";

describe("TailwindContext", () => {
  it("validates built-in, variant, arbitrary, theme and custom utilities", async () => {
    const directory = await mkdtemp(join(process.cwd(), ".tailwind-class-editor-test-"));
    const stylesheet = join(directory, "app.css");
    try {
      await writeFile(
        stylesheet,
        `@import "tailwindcss";
         @theme { --color-brand: #123456; }
         @utility content-auto { content-visibility: auto; }`
      );
      const context = await TailwindContext.create(stylesheet);

      expect(context.isValid("flex")).toBe(true);
      expect(context.isValid("hover:flex")).toBe(true);
      expect(context.isValid("bg-[#123456]")).toBe(true);
      expect(context.isValid("bg-brand")).toBe(true);
      expect(context.isValid("content-auto")).toBe(true);
      expect(context.isValid("group")).toBe(true);
      expect(context.isValid("peer/menu")).toBe(true);
      expect(context.isValid("definitely-not-tailwind")).toBe(false);
      expect(context.isValid("nope:flex")).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("TailwindContext.toCss", () => {
  it("returns annotated CSS for valid classes and null otherwise", async () => {
    const directory = await mkdtemp(join(process.cwd(), ".tailwind-class-editor-test-"));
    const stylesheet = join(directory, "app.css");
    try {
      await writeFile(stylesheet, `@import "tailwindcss"; @theme { --color-brand: #123456; }`);
      const context = await TailwindContext.create(stylesheet);
      const [padding, brand, border, unknown] = context.toCss(["p-4", "bg-brand", "border", "nope"]);
      expect(padding).toContain("padding: calc(var(--spacing) * 4) /* 1rem = 16px */;");
      expect(brand).toContain("background-color: var(--color-brand) /* #123456 */;");
      expect(border).toContain("border-width: 1px;");
      expect(border).not.toContain("@property");
      expect(unknown).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("TailwindContext.rewriteClass", () => {
  it("maps edited declarations back to Tailwind classes", async () => {
    const directory = await mkdtemp(join(process.cwd(), ".tailwind-class-editor-test-"));
    const stylesheet = join(directory, "app.css");
    try {
      await writeFile(stylesheet, `@import "tailwindcss"; @theme { --color-brand: #123456; }`);
      const context = await TailwindContext.create(stylesheet);
      const rewrite = (original: string, declarations: string): unknown =>
        context.rewriteClass(original, declarations);

      expect(context.editableDeclarations("p-4")).toEqual([{ property: "padding", value: "1rem" }]);
      expect(rewrite("p-4", "padding: 1rem")).toEqual({ classes: ["p-4"] });
      expect(rewrite("p-4", "padding: 1.5rem")).toEqual({ classes: ["p-6"] });
      expect(rewrite("p-4", "padding: 24px")).toEqual({ classes: ["p-6"] });
      expect(rewrite("md:hover:p-4", "padding: 2rem")).toEqual({ classes: ["md:hover:p-8"] });
      expect(rewrite("p-4!", "padding: 0")).toEqual({ classes: ["p-0!"] });
      expect(rewrite("-mt-4", "margin-top: -2rem")).toEqual({ classes: ["-mt-8"] });
      expect(rewrite("flex", "display: grid")).toEqual({ classes: ["grid"] });
      expect(rewrite("text-red-500", "color: #123456")).toEqual({ classes: ["text-brand"] });
      expect(rewrite("bg-brand", "background-color: #f00")).toEqual({ classes: ["bg-[#f00]"] });
      expect(rewrite("text-lg", "font-size: 1.5rem; line-height: 1.3333")).toEqual({
        classes: ["text-2xl"]
      });
      expect(rewrite("flex", "display: grid; gap: 1rem")).toEqual({ classes: ["grid", "gap-4"] });
      expect(rewrite("flex", "DISPLAY: GRID")).toEqual({ classes: ["grid"] });
      expect(rewrite("bg-[url(/a.png)]", "background-image: url(/A.png)")).toEqual({
        classes: ["bg-[url(/A.png)]"]
      });
      expect(rewrite("[--my-var:1px]", "--myVar: 1px")).toEqual({ classes: ["[--myVar:1px]"] });
      expect(rewrite("p-4", "")).toEqual({ classes: [] });
      expect(rewrite("p-4", "garbage")).toHaveProperty("error");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20000);
});
