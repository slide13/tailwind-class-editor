# Changelog

## Unreleased

- `@plugin` and `@config` files written as ES modules (`.mjs`, or `.js` in a
  package with `"type": "module"`) are read again when the stylesheet is
  loaded again; they used to keep their first version until VS Code was
  restarted. Such files with top-level `await` no longer fail to load.
- The stylesheet is loaded again when it, a stylesheet it imports, or one of
  its `@plugin` and `@config` files changes, and only then. A changed plugin
  used to be noticed only after some CSS file changed, while every CSS change,
  such as a build writing into `dist` or `.next`, loaded Tailwind again.
- The stylesheet is no longer looked for in `out`, `coverage`, `.next`,
  `.nuxt`, `.output`, `.svelte-kit`, `.turbo` and `.vercel`, and CSS files
  changing there no longer make the extension look for it again.
- The CSS editor is saved once typing has paused for a second, instead of
  right after each change it applies to the code. Saving runs format on save
  and other save participants, which rewrote the CSS editor as you typed.
- In a multi-root workspace, `stylesheet`, `enable`, `hover` and `languages`
  can be set per folder; folder values used to be ignored.
- **Tailwind: Edit Classes as CSS** opens the CSS editor only when the cursor
  is in a class attribute, its name or its value. With the cursor elsewhere,
  it used to open an empty attribute such as `class=""` higher up in the file.
- In the CSS editor, changing only the case of a string, a URL or a custom
  property, as in `content: 'OK'` → `'ok'`, now changes the class; it used to
  be ignored. Custom property names keep their case: `--myVar: 1px` used to
  become `[--myvar:1px]`.
- A file closed or switched to another language while the stylesheet was
  loading no longer keeps its warnings in the Problems panel. Likewise, a
  check still waiting for the stylesheet when the settings changed no longer
  shows its outdated warnings.
- The **Tailwind CSS Class Editor** output channel shows which stylesheet was
  loaded, and errors such as a stylesheet or plugin that failed to load. They
  used to go only to the extension host log, once for each open file.
- The extension starts in any workspace with a CSS file, so files of a
  language added to `tailwindClassEditor.languages`, such as `astro`, are
  checked without first opening a file of a default language.
- A CSS escape past the last Unicode character, such as `.\110000`, in a
  selector of the CSS editor no longer stops the sync and completion with an
  error. Like `\0` and surrogates, it is read as U+FFFD, as CSS does.
- Untitled files are checked, and their class lists shown on hover, with the
  stylesheet of the first workspace folder. Files outside the workspace
  folders are checked when `tailwindClassEditor.stylesheet` is an absolute
  path. Neither was checked before.
- A CSS editor whose file was closed and later opened again, for example
  after it changed on disk, applies its changes to the file as it is now,
  instead of at offsets of its old text.

## 0.2.1

- Parts of class names built at runtime, such as `` `p-${size}` `` or
  `"btn-" + variant`, are no longer reported as unknown classes. Adding a
  class no longer splits them: `` `p-${size}` `` used to become
  `` `p- mt-2${size}` ``.
- The CSS editor no longer drops changes typed while it applies the previous
  one, and two CSS editors of one file stay attached to their attributes when
  one of them changes the length of the code above the other. When the
  attribute is gone, a warning says so instead of edits being ignored.
- Arguments of functions other than class helpers and values of object
  properties are no longer read as classes. In
  `className={buttonVariants({ variant: "ghost" })}`, `ghost` was reported as
  unknown, and deleting its rule in the CSS editor emptied the argument.
- Template syntax in `class` values is no longer reported as unknown classes:
  Svelte `{active ? 'on' : ''}`, `{{ extra }}`, `{% if a %}`, `<%= extra %>`
  and the like. Strings in a Svelte expression are read as conditional
  classes, and a class glued to template syntax, as in `btn-{variant}`, is
  skipped.

## 0.2.0

- The main stylesheet is found once per workspace folder and remembered until
  a CSS file or the settings change, instead of being searched for on every
  check and hover. All CSS files are considered (previously only the first
  100), and a file that imports `tailwindcss` is preferred over one that only
  declares `@theme` or `@utility`.
- Adding a class no longer writes it into a compared string: in
  `className={status === "ready" ? "flex" : "hidden"}` the condition is left
  alone. New classes go only into a string whose classes always apply; when
  there is none, the source is unchanged and a warning explains why.
- Compared strings (`status === "ready"`) and member keys (`styles["card"]`)
  are no longer reported as unknown classes.
- A class with quotes such as `before:content-['OK']` is written with its
  quotes swapped when the string uses the same quote, instead of breaking the
  source.
- The icon no longer has white stripes on its right and bottom edges.
- CI runs type check, lint, unit and integration tests on pull requests, and
  releases are tested as the packaged `.vsix` before they are published.

## 0.1.0

First release.

- Hover `class`, `className` or `:class` to see the CSS of every class in the
  attribute, with theme values resolved.
- **Edit in CSS**: edit the classes as CSS in a peek editor below the
  attribute. Changed values, renamed selectors, and added or deleted rules are
  applied to the code as you type. Tailwind class names and variants are
  completed in selectors.
- Unknown Tailwind classes are reported as warnings.
