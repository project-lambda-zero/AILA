# Frontend Module Standard

## Purpose and scope

AILA has one browser application, `@aila/shell`, in `frontend/`. Backend modules do not ship frontend packages. A module contributes navigation, registered pages, typed API functions and hooks, and optionally wizards or widgets to that shell.

This document defines the implemented module boundary. Backend discovery, routes, contracts, and ownership rules are specified in [MODULE_STANDARD.md](MODULE_STANDARD.md). Shell behavior is detailed in [AI_FIRST_FRONTEND_DESIGN.md](AI_FIRST_FRONTEND_DESIGN.md), and visual tokens in [../.interface-design/system.md](../.interface-design/system.md).

## Current stack

| Area | Implementation |
| --- | --- |
| Application | React 19, Vite 8, TypeScript 6 |
| Workspace | pnpm workspace; `@aila/shell` is the only frontend runtime package |
| Styling | Tailwind CSS 4 through `@tailwindcss/vite`, shadcn components, semantic CSS custom properties |
| Controls | Local shadcn wrappers in `frontend/src/components/ui/`, Base UI primitives, Lucide icons |
| Server state | TanStack Query with typed functions in `frontend/src/api/` |
| Chat | assistant-ui `Thread`, `ThreadList`, and `ExternalStoreRuntime` in the shared workstream chat |
| Navigation | History API and query-string deep links, not a router package |
| Data views | Declarative `DataPage`, bespoke pages, AG Grid, XYFlow, and Monaco where their interaction models are needed |
| Tests and lint | Vitest, jsdom, Testing Library, and oxlint with the workspace anti-slop plugin |

The Vite development server listens on port 3000. `API_BASE` uses the page's protocol and hostname with backend port 8000; there is no Vite API proxy. The preview server uses port 4173.

## Ownership and layout

```text
frontend/
  package.json
  vite.config.ts
  vitest.config.ts
  .oxlintrc.json
  src/
    main.tsx                    QueryClientProvider, TooltipProvider, auth restore
    App.tsx                     auth gate, workstreams, navigation, active surface
    theme.ts                    theme names, persistence, data-theme and mode
    styles/                     global tokens and shell/page CSS
    components/
      ui/                       shadcn component wrappers
      assistant-ui/             shared chat primitives and renderers
    api/                        HTTP, auth, SSE, response types, query hooks
    console/
      nav.ts                    MODULES, ADMIN_CATS, role-restricted entries
      contract.ts               ModulePageProps and shell prop contracts
      pageHistory.ts            query route parsing and formatting
      pages/
        registry.tsx            lazy bespoke pages and configured page keys
        configs.ts              PAGE_CONFIGS
        ConfiguredDataPage.tsx   lazy DataPage/configuration boundary
        DataPage.tsx            generic list, detail, filter, and action page
        formSpecs.ts            configured create/edit forms
        <module>/               module-specific page components when needed
      wizards/                  WizardShell, wizard contracts, registry
      widgets/                  widget catalog, host, layout contracts
      window/                   ConsoleWindow and page chrome
      workstreams/              workstream reducer, tabs, assistant-ui chat
packages/typescript-config/     shared TypeScript configurations
tools/oxlint/                   workspace oxlint rules
```

The shell owns authentication, workstreams, navigation, settings, chat, page resolution, and shared component behavior. A module must not fork those concerns or create a second frontend application.

Each workstream focuses one surface: objective chat, a registered page or wizard, or a specialist transcript. Page components still use `ConsoleWindow` for consistent title, close, minimize, focus, and fullscreen behavior. This does not create a module-owned window manager.

## Adding a module surface

1. Implement the backend module and its HTTP or SSE contracts first. Do not derive UI state from Python models, database tables, local artifact paths, or CLI payloads.
2. Add TypeScript response and request types plus API functions under `frontend/src/api/`.
3. Add TanStack Query hooks, stable query keys, mutations, and invalidation for the new contract.
4. Add a `ModuleDef` to `MODULES` in `frontend/src/console/nav.ts` for a console module, or the appropriate admin declaration for an administrator surface.
5. Register every navigable page as `<moduleId>:<pageId>`, using either `PAGE_CONFIGS` or a lazy bespoke entry.
6. Add create/edit form specs only when the generic page supports the backend operation. Use a bespoke form for domain-specific validation or staged behavior.
7. Add optional wizard or widget entries only when they open real surfaces and read real backend state.
8. Add focused Vitest coverage for consumer-visible routing, validation, error, loading, empty, and mutation behavior.
9. Run the focused tests and the frontend quality commands listed below.

A navigation declaration without a registry entry is a dead link. Add both in the same change. Do not special-case a module in `App.tsx` or `LeftRail.tsx` when the existing navigation and registry data can express it.

## Navigation and page identity

`page()` in `nav.ts` derives a page id by replacing whitespace in its label with hyphens. `grouped()` adds a visual workflow group without changing the registry-key convention. Admin pages use the `admin:` prefix. Entries in `GOD_TIER_ADMIN_ITEMS` are hidden from other users in the rail, but the backend remains the authorization boundary and the page must also handle restricted state honestly.

A page receives `ModulePageProps` from `console/contract.ts`:

- `WindowChromeProps`: window identity, title, focus, close, minimize, and fullscreen callbacks.
- `SectionRouteProps`: the current opaque `section` string and `onNavigate`.
- `EntityBindingProps`: an optional `investigationId`, also used for other bound entity types.
- `PageOpenerProps`: handoff to another registered page.

A bespoke page spreads the applicable chrome props into `ConsoleWindow`. It does not implement a second title bar, shell, router, or page host.

### History API deep links

`pageHistory.ts` parses and formats these query parameters:

| Parameter | Meaning |
| --- | --- |
| `module` | Console module or `admin` |
| `page` | Full registry key |
| `section` | Page-local nested route, encoded as one query value |
| `entity` | Bound investigation, project, assessment, or other entity id |
| `workstream` | Selected durable workstream |
| `thread` | Generic session id when chat, not a page, is focused |
| `specialist` | `vr` or `malware` specialist mode |
| `branch` | Specialist branch id |

Unknown or module-mismatched page keys resolve to `platform:not-found`. Investigation detail routes require a non-nil UUID entity. A page-specific parser owns the inner `section` grammar; the shell must not interpret domain stages or attempt ids.

Use the existing route parser and formatter instead of hand-building `window.location` strings. Preserve unrelated query parameters and the hash through `formatConsolePageUrl`.

## Declarative pages

Use `PAGE_CONFIGS` in `pages/configs.ts` for conventional backend collections. `ConfiguredDataPage` lazily imports the configuration map and `DataPage`, keeping that machinery out of the eager shell.

A configuration can declare:

- endpoint, title, item key, row identity, columns, semantic cell kinds, and empty copy;
- local or server filters, server pagination, offset or page parameters, and full-page fetching when supported;
- create/edit forms, row actions, page actions, bulk actions, downloads, confirmation, and one-time response reveals;
- detail bodies, row viewers, grouping, and parent scopes.

Use `server: true` only when the endpoint implements the corresponding query parameters. Do not present filtering or totals as collection-wide when only the loaded slice was examined. Use a bespoke page when the workflow cannot be represented truthfully by these contracts.

`DATA_PAGE_KEYS` in `registry.tsx` must include the configured key. The registry derives the `ConfiguredDataPage` renderer and wraps it in the shared `Suspense` fallback.

## Bespoke pages and lazy loading

Place substantial module components under `frontend/src/console/pages/<module>/`. Register them in `BESPOKE` with `lazy(() => import(...))`. A bespoke entry overrides a configured entry with the same key.

```tsx
const ExamplePage = lazy(() => import("./example/ExamplePage"));

const BESPOKE = {
  "example:review": {
    title: "example · review",
    render: (props) => <ExamplePage {...props} />,
  },
} satisfies Record<string, PageEntry>;
```

Keep page imports behind the registry boundary. `App.tsx` must not eagerly import a bespoke page. Lazy detail bodies can use the same shared page-level `Suspense` boundary. Small wrappers may compose `ConfiguredDataPage` with a bespoke detail body or toolbar action instead of duplicating list behavior.

## Typed API and server-state rules

Page components do not call `fetch()` directly. Use the appropriate API-layer function:

| Function or module | Use |
| --- | --- |
| `apiFetch` | Typed JSON requests |
| `apiFetchEnvelope` | Endpoints returning an envelope |
| `authorizedFetch` | Raw `Response` needs such as downloads and streams |
| `sse.ts`, `liveEvents.tsx`, `sessionEvents.ts` | Authenticated SSE and live invalidation |
| Area modules such as `pentest.ts`, `malwareHooks.ts`, `sessions.ts` | Domain contracts, functions, keys, and hooks |

The API client holds bearer tokens in memory, shares one refresh across concurrent 401 responses, retries eligible requests after renewal, and tracks identity and team-scope generations. Refresh uses the HttpOnly session cookie. Cookie-authenticated session calls also use the CSRF double-submit header. Team-scoped requests use `X-AILA-Team-ID` when an explicit scope is selected.

Query hooks own query keys and enabled/polling behavior. Mutations invalidate or update affected queries after server confirmation. Stop polling terminal resources where the existing contract supports it. Use `useInfiniteQuery` for cursor-backed history and attempts rather than concatenating pages in component-local fetch logic.

Render pending, error, empty, partial, disabled, and stale states distinctly. Never turn a failed query into an empty inventory or infer successful creation, launch, activation, cancellation, or completion before the backend confirms it.

## Shared visual and interaction components

Use shadcn wrappers from `@/components/ui/` and Tailwind semantic utilities. Reuse `DataPage`, `ConsoleWindow`, shared badges, form fields, wizard parts, and toast behavior before adding local variants. Use `cn` for conditional class composition.

Specialized libraries have specific integration points:

- `CampaignDataGrid.tsx` wraps AG Grid Community with registered modules, themed Quartz parameters, typed columns, stable row ids, sorting, text selection, and keyboard row activation.
- `CampaignGraph.tsx` uses XYFlow for campaign nodes, edges, layout, selection, controls, and detail inspection. Import `@xyflow/react/dist/style.css` with the graph.
- `CodeBlock.tsx` and `SastCodeWorkbench.tsx` use self-hosted Monaco, not the CDN loader. Monaco remains lazy and isolated from the entry bundle; preserve its worker and fallback behavior.

Do not add AG Grid, XYFlow, or Monaco to a page solely for visual consistency. Use semantic HTML lists and shadcn `Table` for simpler interactions, and use the specialized library only for its grid, graph, or editor capabilities.

The shared workstream chat is the assistant-ui integration point. Module pages must not create an unrelated chat runtime or replace AILA session, operation-review, attachment, or specialist APIs with a generic demo adapter.

## Wizards and widgets

`WIZARDS` maps each offered flow to either the existing intake host or a registered page and section. A wizard that resolves to no surface must not appear in the picker. Platform-scoped wizards are available alongside module wizards through `wizardsForModule`.

Widget kinds are declared in `WIDGET_KINDS`, with a matching `WIDGET_CATALOG` entry for every kind. Widget bodies read their own live data and render content only; `WidgetHost` owns chrome. Layout is stored through `PUT /widgets/layout` and edited on `admin:widget-layout`. New workstreams do not enable widgets by default.

## Styling, accessibility, and honesty

- Use semantic utilities such as `bg-background`, `bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`, and `bg-destructive`.
- Use AILA-only tokens through CSS or arbitrary values such as `text-[var(--status-warn)]`; do not invent unregistered Tailwind color names.
- Keep locally hosted font families and theme palettes in `globals.css` and `theme.ts` synchronized.
- Preserve visible focus, labels, keyboard operation, dialog focus containment and restoration, accessible names, and live announcements for asynchronous status.
- Respect reduced-motion, forced-colors, narrow-layout, and coarse-pointer behavior already present in the shell.
- Do not expose raw secrets. Write-only credentials must not reappear in queries, caches, logs, route parameters, or response summaries.
- JSX text is verbatim. Use a real glyph or a string expression for escapes; a bare `\u00b7` child renders as literal text.

## Dependencies and verification

Shared versions come from catalogs in `pnpm-workspace.yaml`. Reference them as `catalog:<name>` in `frontend/package.json`. Do not use literal versions for catalog-managed dependencies, create a module `package.json`, or hand-edit `pnpm-lock.yaml`. Run `pnpm install` after manifest or catalog changes.

Vitest uses jsdom and includes colocated `src/**/*.test.ts`, `src/**/*.test.tsx`, and `scripts/**/*.test.mjs` files. Prefer Testing Library interactions and assertions over implementation snapshots. Mock external API or heavy rendering boundaries narrowly; do not mock the behavior under test.

```bash
pnpm --filter @aila/shell exec vitest run src/path/to/change.test.tsx
pnpm --filter @aila/shell run type-check
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell run test
pnpm --filter @aila/shell run build
```

Use focused tests while developing, then run the applicable complete frontend gates before submission. The build includes TypeScript checking, Vite production output, and the entry-bundle budget check.
