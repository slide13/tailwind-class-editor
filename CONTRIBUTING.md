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
  template literals.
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

Everything, including `tailwindcss`, is bundled into `dist/extension.js` by
esbuild, so the package ships no `node_modules`.

## Releasing

Releases are published by GitHub Actions
([.github/workflows/publish.yml](.github/workflows/publish.yml)) with
Marketplace **Trusted Publishing**: the workflow signs in with GitHub's OpenID
Connect token, so no personal access token is needed (Azure DevOps retired
global PATs on December 1, 2026).

One-time setup, on https://marketplace.visualstudio.com/manage, publisher
`bogomazov-alexey` → **Trusted Publishing** → **Create**:

| Field | Value |
| --- | --- |
| Repository owner | `slide13` |
| Repository | `tailwind-class-editor` |
| Workflow filename | `publish.yml` |
| Environment | leave empty |

For a private repository, run the first publish within 48 hours of creating the
policy.

Each release:

1. Update `version` in `package.json` and add an entry to `CHANGELOG.md`.
2. `npm run package` builds a production bundle (after type check, lint and
   unit tests) and creates `tailwind-class-editor-<version>.vsix`.
3. Check the packaged build on its own: unzip the `.vsix` somewhere and run
   `EXTENSION_PATH=<unzipped>/extension node test-integration/run.mjs`, or
   install it with `code --install-extension tailwind-class-editor-<version>.vsix`.
4. Commit, then tag and push:

   ```sh
   git tag v<version>
   git push origin main v<version>
   ```

   The workflow checks that the tag matches `package.json`, builds the
   package, attaches it to the run as an artifact and publishes it.
