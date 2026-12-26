# AILA Interface Design System

## Purpose and source of truth

AILA uses one Tailwind 4 and shadcn component system inside the `@aila/shell` SPA. The design goal is a dense, keyboard-operable security workbench with explicit evidence and state, not a marketing surface or a separate theme per module.

The authoritative implementation is:

- `frontend/src/styles/globals.css`: palettes, semantic tokens, local fonts, global behavior, and Tailwind `@theme inline` mappings.
- `frontend/src/components/ui/`: shadcn wrappers and their actual sizes, radii, variants, and focus behavior.
- `frontend/src/theme.ts`: theme catalog, `data-theme`, `data-mode`, `dark` class, and persistence.
- `frontend/src/styles/workstream-shell.css`: focused shell geometry and responsive behavior.
- `frontend/src/console/pages/badges.tsx`: shared status and severity semantics.

Use this document with [../docs/FRONTEND_MODULE_STANDARD.md](../docs/FRONTEND_MODULE_STANDARD.md) and [../docs/AI_FIRST_FRONTEND_DESIGN.md](../docs/AI_FIRST_FRONTEND_DESIGN.md). Component source wins if this summary drifts.

## Token architecture

Tokens have three layers:

1. `--aila-*` values hold each named palette's base colors.
2. Product tokens such as `--surface-card`, `--text-primary`, `--accent`, and `--status-warn` give those values semantic roles.
3. shadcn tokens such as `--card`, `--foreground`, and `--primary` reference the product tokens. Tailwind's `@theme inline` exposes the shadcn set as utilities.

Do not hardcode a page palette or create a second mapping in a module. Use semantic utilities first. Use product-only variables in CSS or arbitrary values when no registered Tailwind utility exists.

### shadcn and Tailwind color mapping

| Semantic role | CSS variable | Tailwind examples |
| --- | --- | --- |
| Page | `--background`, `--foreground` | `bg-background text-foreground` |
| Card | `--card`, `--card-foreground` | `bg-card text-card-foreground` |
| Popover, dialog, sheet | `--popover`, `--popover-foreground` | `bg-popover text-popover-foreground` |
| Primary action and accent | `--primary`, `--primary-foreground` | `bg-primary text-primary-foreground` |
| Secondary chrome | `--secondary`, `--secondary-foreground` | `bg-secondary text-secondary-foreground` |
| Hover and subdued surfaces | `--muted`, `--muted-foreground` | `bg-muted text-muted-foreground` |
| Destructive state | `--destructive` | `bg-destructive text-destructive` |
| Inputs and borders | `--input`, `--border` | `border-input`, `border-border` |
| Focus ring | `--ring` | `ring-ring`, `focus-visible:ring-ring/50` |
| Charts | `--chart-1` through `--chart-5` | `bg-chart-1`, `text-chart-2` |
| Sidebar | `--sidebar*` | `bg-sidebar`, `text-sidebar-foreground`, `border-sidebar-border` |

The active mappings are direct references:

- background = `--surface-page`; foreground = `--text-primary`.
- card and popover = `--surface-card`; their foreground = `--text-primary`.
- primary = `--accent`; primary foreground = `--text-on-accent`.
- secondary = `--surface-chrome`; muted = `--surface-hover`; muted foreground = `--text-muted`.
- destructive = `--status-err`; input and border = `--border`; ring = `--accent-hover`.
- chart colors are accent, info, ok, warn, and signal in that order.

`--accent-foreground` is also mapped for shadcn utilities and resolves to `--text-on-accent`. There is no separate `--accent` shadcn surface variable: `--accent` itself is the AILA brand/action color.

### Product-only tokens

These variables do not have automatic Tailwind color registrations. Use them in component CSS or arbitrary values, for example `text-[var(--status-warn)]` or `bg-[var(--surface-sunk)]`.

| Group | Variables |
| --- | --- |
| Surfaces | `--surface-page`, `--surface-sunk`, `--surface-card`, `--surface-chrome`, `--surface-hover`, `--surface-accent` |
| Text | `--text-primary`, `--text-muted`, `--text-faint`, `--text-on-accent` |
| Accent | `--accent`, `--accent-hover`, `--accent-active`, `--accent-interactive`, `--accent-identity` |
| Status colors | `--status-ok`, `--status-info`, `--status-warn`, `--status-err`, `--status-signal`, `--status-muted` |
| Contrast-adjusted status text | `--status-ok-text`, `--status-info-text`, `--status-warn-text`, `--status-err-text`, `--status-signal-text` |
| Additional borders | `--border-soft`, `--border-faint` |
| Overlay | `--scrim` |

Do not use obsolete utility names such as `text-text`, `text-text-muted`, `border-border-subtle`, or `bg-surface`. They are not the current `@theme inline` contract.

## Themes and fonts

`theme.ts` defines Midnight Cloud 8, Frutiger Aero, Synthwave, Vaporwave, PlayStation 1, PlayStation 2, Cyberpunk 2077, The Matrix, Truman Show, Half-Life 1, Y2K Fever, and Vendetta. Midnight Cloud 8 is the fallback.

`applyTheme()` sets:

- `data-theme` to the slug used by the palette blocks;
- `data-mode` to `light` or `dark`;
- the `dark` class for shadcn dark variants;
- local-storage display name and mode when storage is available.

Fonts are self-hosted and loaded by `globals.css`:

| Role | Variable | Family |
| --- | --- | --- |
| Body and controls | `--font-sans` | Familjen Grotesk with system sans fallbacks |
| Data, identifiers, code | `--font-mono` | Monaspace Xenon with monospace fallbacks |
| Brand and selected display treatments | `--font-display` | Apoc Revelations with serif fallbacks |

Body text is 14px with 1.5 line height. `code`, `pre`, `kbd`, `samp`, and `.technical-value` use mono. shadcn's `font-heading` maps to `--font-sans`, not the display face. Use `font-mono` and `tabular-nums` for compared numeric values where alignment matters.

The `.micro-label` contract is 12px, 1.4 line height, 0.08em tracking, and uppercase. Weight variables cover 400, 500, 600, and 700; most shadcn controls use medium weight.

## Spacing, geometry, and radii

The base spacing sequence is 4px: `--space-1` through `--space-16` represent 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, and 64px. Tailwind spacing utilities remain available; use the variables in product CSS when matching existing shell geometry.

| Token | Value | Typical use |
| --- | --- | --- |
| `--control-h` | 32px | Default controls |
| `--control-h-lg` | 36px | Large controls |
| `--row-h` | 42px | Dense rows |
| `--header-h`, `--panel-title-h` | 40px | Headers |
| `--topbar-h`, `--menubar-h` | 48px | Legacy/shared panel geometry |
| `--statusbar-h`, `--panel-status-h` | 24px | Panel status geometry |

The focused workstream header is 54px and the minimized rail is 70px. Desktop navigation opens from 240 to 480px, defaulting to 320px. The focused shell has no desktop outer inset; compact layouts use 8px.

AILA radius variables are 2, 3, 4, 6, and 999px. shadcn's base `--radius` is 0.375rem, and its Tailwind scale derives `--radius-sm` through `--radius-4xl`. This produces the actual component styles:

- Button, input, alert, and default tabs use `rounded-lg`.
- Cards and dialog content use `rounded-xl`.
- Badges use `rounded-4xl`; progress tracks use `rounded-full`.
- Workstream tabs use focused 4 to 6px radii from their own CSS.

Do not replace component variants merely to enforce an older sharp-corner specification. Extend a wrapper with `className` only for a real layout need.

## Component contracts

### Buttons

`Button` supports `default`, `outline`, `secondary`, `ghost`, `destructive`, and `link` variants. Sizes are `default`, `xs`, `sm`, `lg`, `icon`, `icon-xs`, `icon-sm`, and `icon-lg`.

- Default height is 32px; large is 36px; small is 28px; extra small is 24px.
- Primary uses `bg-primary text-primary-foreground`.
- Destructive uses a translucent destructive background and destructive text.
- Focus uses border ring and a three-pixel ring at 50 percent ring color.
- Disabled controls are non-interactive and visually reduced; icon-only controls still require accessible names.

Use one visually primary action for a local task. Routine navigation and secondary operations use outline or ghost. Keep destructive actions isolated and confirm consequential operations through the existing backend flow.

### Cards, alerts, and empty states

`Card` uses `bg-card`, `text-card-foreground`, `rounded-xl`, and a foreground ring rather than a decorative drop shadow. Its default spacing is 16px and `size="sm"` uses 12px. Compose `CardHeader`, `CardTitle`, `CardDescription`, `CardAction`, `CardContent`, and `CardFooter` instead of recreating card anatomy.

`Alert` has default and destructive variants. Use `AlertTitle` and `AlertDescription`; destructive descriptions remain destructive-toned. An error is not an empty state.

`Empty` and its header, media, title, description, and content parts represent confirmed absence. `Spinner` and pending status text represent unresolved loading. `Skeleton` is for layout-preserving loading only, not fabricated rows or counts.

### Forms

Use `FieldSet`, `FieldLegend`, `FieldGroup`, `Field`, `FieldLabel`, `FieldDescription`, and `FieldError` with shadcn inputs, selects, checkboxes, radio groups, switches, and textareas.

- Vertical fields are the default; horizontal and responsive orientations are explicit.
- Associate every control with a label.
- Connect validation text using `aria-describedby` and set `aria-invalid` on the responsible control.
- `FieldError` uses `role="alert"` and destructive text.
- Preserve write-only credential behavior. Never repopulate a secret from a query cache or route.

### Tables and lists

The shadcn `Table` wrapper supplies horizontal overflow, 14px cells, 40px headers, borders, and muted hover/selected states. Use it for straightforward semantic rows. Use stacked lists for narrative evidence and workflows whose current contract excludes tables.

AG Grid is reserved for dense grid interactions. `CampaignDataGrid` registers Community modules, uses Quartz with AILA variables, 40px headers, 42px standard rows, a 420px maximum height, stable row ids, deterministic sorting, selectable text, and Enter or Space row activation outside nested interactive controls.

Do not build a custom grid when this existing wrapper satisfies the domain. Do not use AG Grid solely to style a small static list.

### Status and severity

`StatusBadge` and `SeverityBadge` combine an outline badge, icon, and text. Their tone mapping is:

| Tone | Color |
| --- | --- |
| `ok` | `--status-ok` |
| `live`, `info` | `--status-info` |
| `warn` | `--status-warn` |
| `err` | `--status-err` or Tailwind `destructive` |
| `muted` | `--text-faint` and muted border/text |

Critical and high severity use `err`; medium and moderate use `warn`; low uses `info`; none and unknown use `muted`. Running uses `live`, completed/succeeded use `ok`, failed/error/crashed use `err`, queued/created/waiting use `info`, and paused/stalled/pending use `warn`. Cancelled, archived, disabled, abandoned, and similar inactive states are muted.

Unknown states remain visible with muted treatment. Never derive severity from unrelated fields, and never use accent alone to imply criticality. Status text and icons remain present alongside color.

### Chat

assistant-ui elements in `components/assistant-ui/` use the same shadcn and token system. Markdown, reasoning, attachments, tool calls, follow-up suggestions, and thread lists are shared elements. `WorkstreamChat` supplies actual runtime state and supported actions.

Do not create a module-specific chat skin, add unsupported composer buttons, or substitute placeholder tool output. Chat progress and operation state come from AILA sessions, turns, events, and branch transcripts.

### Graphs and code

XYFlow campaign visuals import the library CSS and use product variables for nodes and edges. Preserve labelled node details, controls, and a non-graph way to inspect the same evidence.

Monaco is self-hosted and lazy. `CodeBlock` uses read-only display, a 13px mono font, bounded height, line numbers, no minimap, and a readable plain-pre fallback. Do not configure Monaco to load from a CDN or import it into the eager shell.

## Motion, focus, and responsive behavior

Global focus is a 2px `--accent-hover` outline with 2px offset; shadcn wrappers may use their more specific ring treatment. Do not remove either without an equivalent visible focus indicator.

Timing tokens are 100ms, 150ms, and 200ms with `--ease-out`. Reduced-motion CSS collapses animation and transition durations and disables smooth scrolling. Forced-colors mode adjusts focus and component boundaries. Avoid bounce, spring, or motion that communicates unverified progress.

Scrollbars are 8px with surface and border tokens. Long identifiers and evidence must wrap or scroll intentionally. Narrow layouts stack controls rather than clipping them. Existing coarse-pointer rules enlarge selected controls to 44px; preserve these hit areas when changing workflows.

## Adding or changing UI

1. Reuse the nearest shadcn wrapper and existing console pattern.
2. Compose semantic Tailwind classes; use `cn` for conditional classes.
3. Add a product token only when existing roles cannot express the need, and map it through every theme rather than hardcoding one palette.
4. Update `globals.css` and `theme.ts` together for a theme addition or rename.
5. Keep module-specific layout in the lazy module page, not in global shell CSS.
6. Verify keyboard use, accessible names, focus restoration, loading/error/empty states, reduced motion, forced colors, narrow layout, and coarse pointers as applicable.
7. Add focused Vitest and Testing Library coverage for changed behavior, then run the frontend gates listed in [../docs/FRONTEND_MODULE_STANDARD.md](../docs/FRONTEND_MODULE_STANDARD.md).

## Anti-patterns

- Carbon classes, Carbon compatibility CSS, or a second component library.
- Literal hex colors in ordinary page components instead of semantic tokens.
- Invented utilities that are absent from `@theme inline`.
- Remote font or Monaco runtime dependencies.
- Fake KPI strips, default widgets, decorative notifications, or invented progress.
- Raw JSON used as a general domain-value renderer.
- Color-only status, unlabelled icon buttons, click-only rows, or dialogs without focus restoration.
- Eager imports of Monaco, bespoke pages, or other heavy viewers into the shell entry point.
