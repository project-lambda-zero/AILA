# AI-First Cyber-Operations Frontend Design

Status: **implemented**

## 1. Product thesis

AILA is an AI-orchestrated security workbench. Chat expresses intent; investigations, integrations, targets, evidence, exports, and approvals remain durable objects. The interface uses one compact chrome bar, a complete on-demand module navigator, and one focused work surface per workstream.

## 2. Binding decisions

| ID | Decision | Binding outcome |
| --- | --- | --- |
| D1 | AI-first for security operators | Chat is the default command surface. Structured controls open when the task needs them. |
| D2 | Durable per-user workstreams | Tabs retain their objective, generic session, bound object, drafts, current page, and current specialist in browser storage scoped to the authenticated user. |
| D3 | One focused surface | A workstream focuses exactly one of objective chat, a registered page/wizard, or a specialist transcript. Opening another page replaces the visible page; it never creates a split, grid, floating window, or dock. Other current objects remain stored. |
| D4 | User-owned navigation | Only explicit user actions select modules, create/close tabs, open pages, switch surfaces, or steer specialists. Session responses never control shell geometry. |
| D5 | No layout protocol | The frontend sends message content only to generic sessions. It does not send `layout_context`, consume `layout_actions`, or restore the Dante layout backend. |
| D6 | Native reference palette and type | The reference shell uses #0c0c0d, #131314, #3a3a3a, #ff5f87, #d8c3a8, and #a89176 with Segoe UI for ordinary text and Consolas for mono text. Other product themes remain available outside this native reference render. |
| D7 | Unified stock component system | Stock shadcn/Tailwind controls implement brand, menu, search, tabs, New, Close, quick settings, forms, dialogs, tables, and module surfaces with semantic theme properties and Lucide icons. Tabs retain roving focus, automatic arrow/Home/End selection, and Delete to close. Compact navigation uses the stock Sheet. Carbon and its compatibility styles are removed. |
| D8 | Exact native shell geometry | At 1400x880 the page is #0c0c0d and the shell is x=22, y=22, 1356x836 with a 14px radius and #3a3a3a border. The header ends at y=76 (54px), the minimized rail ends at x=92 (70px), and no statusbar exists. Menu, text-only AILA brand, real tabs/New, and text SEARCH occupy the reference positions. Docs, notifications, Back, and fullscreen controls remain real actions inside the navigation drawer. |
| D9 | Latest-active module resume | Selecting a module resumes its most recently updated workstream. Only explicit New creates another objective. Closing a tab affects only that tab. |
| D10 | Minimal empty state | A new workstream shows only a centered module-aware composer. No visible widget, dashboard, recent-items table, feature card, or secondary surface is enabled by default. |
| D11 | Complete current navigation | The drawer preserves every module, direct list, wizard, pinned work item, admin category, role gate, and user settings entry. |
| D12 | Resizable drawer | Desktop navigation starts minimized, opens as a drawer, supports pointer and keyboard resizing, and persists width/minimized state per user. Compact navigation remains an ephemeral accessible modal. |
| D13 | Generic governed operations | Objective chat uses content-only session APIs and existing operation action cards, approval dialogs, binary/secret handling, and wizard handoffs. It does not open an inner operation-catalog window or create an Operations session from the composer. |
| D14 | Specialist steering | A user selects a real VR or malware branch from the bound investigation. The focused specialist validates branch inventory, shows that branch transcript, and posts steering with its branch id. |
| D15 | Existing module surfaces | Registered pages, direct lists, forms, wizards, settings, X-Ray, browser history, evidence, exports, and provenance remain intact. Only the active page mounts. |
| D16 | Shared geometry | The shell root exposes `--aila-shell-inset: 22px`, `--aila-header-height: 54px`, `--aila-chrome-height: 76px`, and `--aila-nav-width: 92px` at the native viewport. The chrome and nav variables are viewport offsets for existing fixed-position surfaces. Header tabs are x=226, y=34, 42px high with 6px radii; the shell and focused surface use the reference radii rather than flush/small-radius substitutes. |
| D17 | Existing ICUHUB continuity | SettingsOverlay props and lazy ICUHUB connector wiring remain unchanged. Verify/recover links open settings early without parameter cleanup; other callbacks retain the URL hash during cleanup. |
| D18 | assistant-ui workstream chat | Both objective and specialist chat use stock assistant-ui `Thread`/`ThreadList` with `ExternalStoreRuntime`, backed by existing AILA APIs and TanStack Query. Workstream persistence, specialist branch routing, and operation review remain binding; chat exposes only supported, functional controls. |

## 3. State and interaction contract

- `activeSurface` is `chat`, `page`, or `specialist`; there is no pane collection or layout history.
- The current page and specialist remain durable when objective chat is focused. Page Close/Minimize returns to objective chat without a dock.
- Page identity is stable at `<workstream-id>:page`, so section changes and browser navigation preserve the active surface identity.
- Browser history stores the workstream and page ids. Direct registered deep links restore module, section, and entity.
- Generic sessions create and post only by explicit user action. Workstreams do not automatically borrow another objective's session.
- Send locks survive tab switches; expected-draft checks prevent an older send from clearing newer input.
- No new plan review, execution-mode, risk-tier, or layout-approval step is introduced.
- Objective and specialist chat are two modes of the same assistant-ui external-store contract. Runtime adaptation must not replace existing AILA APIs or TanStack Query hooks, bypass operation review, weaken branch validation/routing, or move durable workstream state into a second store.

## 4. Component architecture

| Surface | Implementation |
| --- | --- |
| Chrome | Semantic shell header with stock shadcn `Button`/`Tabs`, text-only brand, and `WorkstreamTabs`; pointer Close retains the Delete keyboard equivalent and New remains visible. Drawer utilities host docs, notifications, Back, and fullscreen. |
| Navigation | Existing `LeftRail` plus `useNavigationGeometry`; per-user width, minimized state, investigation pins, desktop drawer resizing, and compact stock Sheet with focus containment and invoker restoration |
| Objective chat | Lazy `WorkstreamChat` using stock assistant-ui `Thread`/`ThreadList` and `ExternalStoreRuntime`, existing AILA APIs and TanStack Query hooks, and existing generic operation review/action components |
| Specialist chat | The same focused component and external-store runtime bound to the validated VR/malware branch transcript and existing branch-targeted steering hooks |
| Pages and wizards | Existing registry renderers and `ConsoleWindow` chrome inside one `.workstream-surface` |
| Settings | Existing lazy `SettingsOverlay` with its current props and ICUHUB account/callback behavior |
| Persistence | Versioned per-user localStorage for workstreams and navigation; no database migration |

## 5. Acceptance criteria

| Scenario | Passing behavior |
| --- | --- |
| Start or resume work | Default route shows the new aesthetic and centered composer. Module selection resumes the latest objective; New creates one empty tab. |
| Switch work | Only the selected workstream and its single focused surface mount. Drafts and current objects survive tab switches and reloads. |
| Browse and operate | Every visible tab, drawer item, search/docs action, chat action, page control, and settings entry performs its real action. Stock assistant-ui controls render only when backed by supported behavior; no placeholder, decorative, or fake chat action is exposed. |
| Open structured work | A page or wizard replaces the visible page without overlapping windows, a multi-pane grid, or a minimized dock. |
| Steer a specialist | The user chooses a real branch and sends branch-targeted steering; objective session and draft remain independent. |
| Navigate history | Registered deep links, section/run/attempt/entity routes, route-less Back, and emailed ICUHUB capabilities remain wired. |
| Use compact and keyboard layouts | The single chrome remains usable, compact navigation traps/restores focus, and drawer resizing has keyboard equivalents. |
| Preserve identity | No replacement palette, stacked header, decorative control, fake count, default widget, or agent-controlled layout mechanism appears. |

## 6. Implementation record

The focused shell supersedes the earlier split-pane prototype. `App.tsx` composes per-user workstreams with one active surface inside the native 1400x880 reference frame: 22px outer inset, rounded 1356x836 shell, 54px header, 70px minimized rail, and no statusbar. Reference typography is Segoe UI with Consolas for mono text. The workstream reducer contains no open/split/focus/reorder pane protocol or agent layout transactions. Generic session contracts remain content-only. Both objective and specialist `WorkstreamChat` modes lazy-load stock assistant-ui `Thread`/`ThreadList` over `ExternalStoreRuntime`. Stock shadcn/Tailwind components, semantic theme properties, and Lucide icons now form the single design system across the shell, shared controls, dialogs, forms, tables, navigation, wizards, operations, and module pages. Carbon, Carbon compatibility CSS, and the Sass pipeline are removed. Monaco, AG Grid, XYFlow, SVG visualizations, terminal execution, virtualization, streaming, and ConsoleWindow geometry remain specialized implementations. Existing AILA APIs, TanStack Query, workstream persistence, specialist branch routing, and operation review remain authoritative, and unsupported chat controls are omitted.

Focused regressions cover tab lifecycle, latest-module resume, per-user persistence, single-page replacement, no default widgets/dock/second chrome, browser history, compact drawer isolation, navigation geometry, and the content-only generic chat boundary. No database migration is required.
