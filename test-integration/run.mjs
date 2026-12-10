import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { runTests } from "@vscode/test-electron";
import console from "node:console";
import process from "node:process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// EXTENSION_PATH: run the suite against another copy, e.g. an unpacked .vsix.
const extensionPath = process.env.EXTENSION_PATH ?? root;
const outfile = join(root, "out-integration", "suite.js");

await build({
  entryPoints: [join(root, "test-integration/suite/index.ts")],
  bundle: true,
  outfile,
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node20",
  logLevel: "warning"
});

// Use a local VS Code when available (offline-friendly); otherwise download one.
const localCandidates = [
  process.env.VSCODE_EXECUTABLE_PATH,
  "/Applications/Visual Studio Code.app/Contents/MacOS/Electron",
  "/Applications/Visual Studio Code.app/Contents/MacOS/Code"
].filter(Boolean);
const vscodeExecutablePath = process.env.VSCODE_DOWNLOAD
  ? undefined
  : localCandidates.find((candidate) => existsSync(candidate));

const userData = join(root, ".vscode-test/user-data");
// Tests change user settings: start without them, also after a run that was cut short.
await rm(join(userData, "User/settings.json"), { force: true });

try {
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: extensionPath,
    extensionTestsPath: outfile,
    launchArgs: [join(root, "test-integration/fixture"), "--disable-extensions", "--disable-workspace-trust", "--user-data-dir", userData]
  });
} catch (error) {
  console.error("Integration tests failed:", error);
  process.exit(1);
}
