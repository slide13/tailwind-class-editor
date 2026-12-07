import { build, context } from "esbuild";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";

const production = process.argv.includes("--production");
const require = createRequire(import.meta.url);

/**
 * `virtual:tailwind-stylesheets`: Tailwind's own stylesheets, embedded so that
 * `@import "tailwindcss"` works in workspaces without node_modules.
 */
const bundledStylesheets = {
  name: "bundled-tailwind-stylesheets",
  setup(builder) {
    builder.onResolve({ filter: /^virtual:tailwind-stylesheets$/ }, (args) => ({
      path: args.path,
      namespace: "tailwind-stylesheets"
    }));
    builder.onLoad({ filter: /.*/, namespace: "tailwind-stylesheets" }, async () => {
      const root = dirname(require.resolve("tailwindcss/package.json"));
      const names = ["index.css", "theme.css", "preflight.css", "utilities.css"];
      const files = Object.fromEntries(
        await Promise.all(names.map(async (name) => [name, await readFile(join(root, name), "utf8")]))
      );
      return { contents: `export default ${JSON.stringify(files)};`, loader: "js" };
    });
  }
};

const options = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node20",
  sourcemap: !production,
  minify: production,
  logLevel: "info",
  plugins: [bundledStylesheets]
};

if (process.argv.includes("--watch")) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
