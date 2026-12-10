# Tailwind CSS Class Editor

See what a whole Tailwind class list does, and change it by editing plain CSS.
For Tailwind CSS v4 in HTML, JSX/TSX, JavaScript, TypeScript, Vue and Svelte.

- **Class list → CSS on hover.** Hover the `class`, `className` or `:class`
  attribute name to see the CSS of every class in it, with theme values
  resolved: `padding: calc(var(--spacing) * 4) /* 1rem = 16px */;`.
- **Edit classes as CSS.** Click **Edit in CSS** in that hover: a CSS editor
  opens right below the attribute. Change a value and the class follows:
  `padding: 24px` turns `p-4` into `p-6`.
- **Add classes without knowing their names.** Write `margin-top: 8px` and get
  `mt-2`, or pick from completion of all Tailwind classes and variants.
- **Unknown classes flagged.** Typos such as `flex-colum` are reported as
  warnings.

Classes are interpreted by Tailwind's own v4 compiler with your stylesheet, so
your `@theme`, `@utility`, `@plugin` and `@custom-variant` rules are taken into
account.

## Getting started

1. Install the extension.
2. Open a project with a Tailwind CSS v4 stylesheet, for example:

   ```css
   @import "tailwindcss";

   @theme {
     --color-brand: #6d28d9;
   }
   ```

   It is found automatically. It works even before `npm install`: Tailwind's
   own stylesheets are built into the extension.
3. Hover the name of a `class` or `className` attribute.

## Hover: the CSS of the whole class list

```html
<div className="flex p-4 md:text-lg hover:bg-brand typo">
```

Hovering `className` (the attribute name, not the classes) shows an
**Edit in CSS** link and then:

```css
.flex {
  display: flex;
}

.p-4 {
  padding: calc(var(--spacing) * 4) /* 1rem = 16px */;
}

@media (width >= 48rem) {
  .md\:text-lg {
    font-size: var(--text-lg) /* 1.125rem = 18px */;
    line-height: var(--tw-leading, var(--text-lg--line-height)) /* 1.5556 */;
  }
}

@media (hover: hover) {
  .hover\:bg-brand:hover {
    background-color: var(--color-brand) /* #6d28d9 */;
  }
}

/* typo: unknown Tailwind CSS class */
```

Each class appears once, in the order it is written. Hovering a single class
is left to the official Tailwind CSS IntelliSense extension, and the two work
side by side.

## Editing classes as CSS

Click **Edit in CSS** in the hover, or put the cursor in the attribute and run
**Tailwind: Edit Classes as CSS** from the Command Palette. A peek editor opens
below the attribute with one rule per class, values resolved:

```css
/* className in App.tsx. Edit values or class names; changes apply as you type. … */

.flex {
  display: flex;
}

.md\:p-4 {
  padding: 1rem;
}
```

It is a regular CSS editor, so CSS completion, validation and highlighting
work. Changes are applied to your code as you type:

| In the CSS editor | In your code |
| --- | --- |
| `padding: 1rem` → `padding: 24px` | `md:p-4` → `md:p-6` |
| `font-size: 1.125rem; line-height: 1.5556` → `1.5rem; 1.3333` | `text-lg` → `text-2xl` |
| `display: flex` → `display: grid; gap: 1rem` | `flex` → `grid gap-4` |
| `color: …` → `color: #f00` | `text-red-500` → `text-[#f00]` |
| rename `.p-4` to `.p-8` | `p-4` → `p-8`, values refreshed |
| delete a rule | the class is removed |
| add `.mt-2 {}` | `mt-2` is added |
| add `{ margin-top: 8px; }` | `mt-2` is added |
| type `display: flex; flex-direction: column` into the rule of the typo `.flex-colum` | `flex-colum` → `flex flex-col` |

How classes are chosen:

- **Theme classes first.** A class from your theme that generates exactly the
  CSS you typed is preferred (`24px` → `p-6`, `#6d28d9` → `bg-brand`), with
  `px` and `rem` treated as equal. Otherwise an arbitrary value is used
  (`bg-[#f00]`).
- **Variants and `!important` are kept**: `md:hover:p-4` becomes
  `md:hover:p-6`.
- **One rule can become several classes** when no single class matches, and
  the rule's selector is renamed to match (`.grid.gap-4`).

Adding classes:

- Start a new rule with `.` and pick a class. Tailwind class names and variants
  (`md:`, `hover:`, `group-hover:` …) are completed, with their CSS shown in the
  details. The rule body is filled in for you.
- Or write only the declarations and let the extension find the class.
- New classes go into the first string whose classes always apply, after its
  last class, also when the attribute is empty (`class=""`): the attribute
  itself, a template literal, or an unconditional argument of `cn`, `clsx`,
  `classnames`, `cx`, `twMerge` or `twJoin`. They never go into a branch of a
  condition (`a ? "x" : "y"`, `a && "x"`), an object key or an argument of
  another function. When there is no such string, as in
  `className={ready ? "flex" : "hidden"}`, the source is left unchanged and a
  warning explains why.
- Quotes in a class are swapped to fit its string: `content-['OK']` is written
  as `content-["OK"]` into `className='…'`. A class that fits neither quote is
  not written.

While you type:

- Nothing is applied while a selector or value is incomplete, and an emptied
  rule body keeps its class. Delete the whole rule to remove a class.
- Selectors can be written escaped (`.md\:p-4`) or as plain Tailwind
  (`.md:p-4`, `.w-1/2`).
- The sync works both ways: when the attribute changes in your code, the CSS
  editor is refreshed.
- The CSS editor is saved a second after you stop typing, so format on save
  does not rewrite it as you type.

## Where classes are read

The extension reads the static class names in `class`, `className` and Vue's
`:class` attributes:

- plain strings: `class="flex p-4"`;
- template literals and strings inside expressions:
  `` className={`p-4 ${active ? "bg-brand" : "bg-white"}`} ``;
- string arguments of class helpers (`cn`, `clsx`, `classnames`, `classNames`,
  `cx`, `twMerge`, `twJoin`, `tw`) inside the attribute:
  `className={cn("p-4", active && "flex")}`;
- strings in Svelte expressions inside an attribute value:
  `class="card {active ? 'bg-brand' : ''}"`;
- Vue arrays and objects with quoted keys:
  `:class="['p-4', { 'font-bold': active }]"`.

Arguments of other functions, such as `buttonVariants({ variant: "ghost" })`,
and values of object properties are not class names and are not read.
Template syntax in an attribute value, such as `{{ … }}`, `{% … %}`,
`<%= … %>` or `<?= … ?>`, is skipped.

Unknown classes are reported as `unknown-tailwind-class` warnings with the
exact range of the class.

## Commands

| Command | Description |
| --- | --- |
| **Tailwind: Edit Classes as CSS** | Opens the CSS editor for the attribute at the cursor. |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `tailwindClassEditor.enable` | `true` | Report unknown Tailwind classes. |
| `tailwindClassEditor.hover` | `true` | Show the CSS of the class list when hovering `class`/`className`. |
| `tailwindClassEditor.stylesheet` | `""` | Path to the main Tailwind stylesheet, relative to the workspace folder or absolute. Empty: found automatically. |
| `tailwindClassEditor.languages` | `html`, `javascript`, `javascriptreact`, `typescript`, `typescriptreact`, `vue`, `svelte` | Language IDs to inspect. |
| `tailwindClassEditor.debounce` | `200` | Delay in milliseconds before a changed document is checked. |

In a multi-root workspace, every setting except `debounce` can be set per
folder, for example a different `stylesheet` for each.

The stylesheet is found automatically among the CSS files of the workspace
folder, outside folders of dependencies and build output (`node_modules`,
`dist`, `build`, `out`, `coverage`, `.git`, `.next`, `.nuxt`, `.output`,
`.svelte-kit`, `.turbo`, `.vercel`): a file that imports `tailwindcss`,
otherwise one that contains `@theme` or `@utility`, trying files closer to the
folder root first. If your project has several, set
`tailwindClassEditor.stylesheet`. The result is remembered and looked up again
when a CSS file outside those folders or the settings change. The stylesheet
is loaded again when it, a stylesheet it imports, or one of its `@plugin` and
`@config` files changes. The **Tailwind CSS Class Editor** output channel
(**View → Output**) shows which stylesheet was loaded, and why one failed to
load.

Untitled files use the stylesheet of the first workspace folder. Files outside
the workspace folders are checked only when `tailwindClassEditor.stylesheet`
is an absolute path.

## Requirements and limitations

- VS Code 1.96 or later. Tailwind CSS v4 only; v3 projects (a
  `tailwind.config.js` without a v4 stylesheet) are not supported.
- The workspace must be trusted: loading the stylesheet can run JavaScript from
  its `@plugin` and `@config` rules. Plugins and configs written in TypeScript
  are not supported. Files that a plugin or config imports itself are read
  once: reload the window after changing them.
- Only static classes are read. Fully dynamic values such as
  `className={styles}` are ignored, and classes cannot be added to them. The
  same goes for unquoted Vue object keys (`{ active: isActive }`), Svelte
  `class:` directives, and class strings outside an attribute, such as `cva()`
  definitions. Parts of class names built at runtime, such as
  `` `p-${size}` ``, `"btn-" + variant` or `btn-{variant}`, are skipped, and
  an added class never splits them.
- The CSS editor shows each class as a flat rule: variants such as `md:` live
  in the selector name, without their `@media` wrapper.
- Rem values are converted to px with a 16px root font size.
- The first time the CSS editor opens, every Tailwind class is indexed once
  (about a second).

The extension makes no network requests and collects no telemetry.

## Feedback

Bugs and ideas: [GitHub issues](https://github.com/slide13/tailwind-class-editor/issues).

Tailwind CSS is a trademark of Tailwind Labs Inc. This extension is not
affiliated with or endorsed by Tailwind Labs.
