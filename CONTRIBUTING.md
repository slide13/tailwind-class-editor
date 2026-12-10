# Contributing

Requirements: Node.js 22+ (20 works, but `vsce` 4 officially needs 22), npm and VS Code 1.96+.

```sh
npm install
npm test                  # unit tests (vitest)
npm run check             # type check and lint
npm run build             # development build to dist/
npm run test:integration  # end-to-end tests in a real VS Code
```

The integration tests open `test-integration/fixture` in VS Code and check
diagnostics, the hover and the CSS editor. They use a locally installed VS Code
if found (or `VSCODE_EXECUTABLE_PATH`); set `VSCODE_DOWNLOAD=1` to download a
fresh copy instead.

Press **F5** in VS Code to start an Extension Development Host.

## How it works

- `src/extractor.ts` finds `class`/`className`/`:class` attributes and the
  static class names in them, including strings inside ternaries, arrays and
  template literals. It skips compared strings (`status === "ready"`) and
  member keys (`styles["card"]`), and marks the strings whose classes always
  apply. `src/attribute-edits.ts` turns sheet edits into source edits: new
  classes go only into such a string, with quotes swapped to fit it.
- `src/tailwind-context.ts` loads the workspace stylesheet with Tailwind's
  `__unstable__loadDesignSystem` API. It validates classes, generates their
  CSS, and maps edited declarations back to classes: first an exact match
  among all classes Tailwind lists, then arbitrary values canonicalized by
  Tailwind. Keep `tailwindcss` within v4 and run the tests before upgrading it.
- `src/tailwind-loader.ts` resolves `@import`, `@plugin` and `@config`.
  Tailwind's own stylesheets are embedded in the bundle as a fallback for
  workspaces without `node_modules`.
- `src/class-sheet.ts` renders the CSS editor's content and works out what an
  edit means for the source. `src/class-editor.ts` hosts it in a peek view
  backed by an in-memory file system and keeps both sides in sync.

`src/stylesheet-locator.ts` picks the workspace stylesheet and caches it per
folder, and `src/context-cache.ts` keeps each loaded design system until a
file it was loaded from changes. `src/extension.ts` watches CSS and JavaScript
files: a change loads again what depends on it, and a CSS change outside build
folders makes the folder's stylesheet looked for again.

Everything, including `tailwindcss`, is bundled into `dist/extension.js` by
esbuild, so the package ships no `node_modules`.

## Releasing

Releases are published by GitHub Actions
([.github/workflows/publish.yml](.github/workflows/publish.yml)) with
Marketplace **Trusted Publishing**: the workflow signs in with GitHub's OpenID
Connect token, so no personal access token is needed (Azure DevOps retired
global PATs on December 1, 2026).

Pull requests and pushes to `main` run type check, lint, unit tests and the
integration tests ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

Each release goes through a `release/<version>` branch and a pull request into
`main`:

1. Branch off an up-to-date `main`:

   ```sh
   git switch main && git pull
   git switch -c release/<version>
   ```

2. Run `npm version <version> --no-git-tag-version`, which updates
   `package.json` and `package-lock.json` without committing or tagging, and
   rename the `## Unreleased` section of `CHANGELOG.md`, where pull requests
   add their entries, to `## <version>`.
3. Optionally, check the package locally: `npm run package` builds a
   production bundle (after type check, lint and unit tests) and creates
   `tailwind-class-editor-<version>.vsix`; unzip it somewhere and run
   `EXTENSION_PATH=<unzipped>/extension node test-integration/run.mjs`, or
   install it with `code --install-extension tailwind-class-editor-<version>.vsix`.
4. Commit as `chore: release <version>`, push the branch and open a pull
   request into `main`. Merge it when CI passes.
5. Tag `main` and push the tag:

   ```sh
   git switch main && git pull
   git tag v<version>
   git push origin v<version>
   ```

   The workflow checks that the tag matches `package.json`, builds the
   package, runs the integration tests against the unpacked `.vsix`, attaches
   it to the run as an artifact and, in a separate job that alone can request
   the OpenID Connect token, publishes it.
