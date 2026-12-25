# AI-First Frontend Design

## Purpose and current state

AILA is an AI-orchestrated security workbench implemented as one `@aila/shell` SPA. Chat expresses operator intent, while sessions, investigations, targets, assessments, evidence, schedules, exports, and approvals remain durable backend objects. Structured pages and explicit controls remain available whenever a task needs precise configuration or review.

This document describes the implemented shell, not a proposed layout or a phased migration. Module extension rules live in [FRONTEND_MODULE_STANDARD.md](FRONTEND_MODULE_STANDARD.md), and visual tokens live in [../.interface-design/system.md](../.interface-design/system.md).

## Product principles

1. **Chat and structured work are peers.** The objective composer starts intent-driven work. Registered pages provide exact fields, filters, evidence, and operation state.
2. **Workstreams belong to the operator.** Only user actions select modules, create or close tabs, open pages, switch surfaces, choose specialists, or send messages.
3. **One surface has focus.** A workstream shows objective chat, a page or wizard, or a specialist transcript. Opening one does not erase the other durable objects.
4. **Backend state is authoritative.** The browser does not invent progress, branches, operation results, availability, or authorization.
5. **Existing APIs remain the boundary.** assistant-ui adapts rendering and interaction; it does not replace sessions, investigation steering, operation review, or TanStack Query.
6. **No agent layout protocol.** Generic session submissions carry message content and supported attachments, not `layout_context` or `layout_actions`. Session responses cannot rearrange the shell.
7. **One component system.** Tailwind 4, local shadcn components, semantic theme tokens, and Lucide icons serve the shell and module pages.

## Runtime architecture

| Concern | Implementation |
| --- | --- |
| Bootstrap | `main.tsx` restores the theme and session, creates one TanStack `QueryClient`, and mounts `App` under providers |
| Shell | `App.tsx` owns the auth gate, workstreams, navigation, settings, page surface, and browser history |
| Workstreams | `console/workstreams/model.ts` and `useWorkstreams.ts` provide the reducer and per-user persistence |
| Chat | Lazy `WorkstreamChat` adapts AILA state to assistant-ui external-store runtimes |
| Pages | `console/pages/registry.tsx` resolves configured and lazy bespoke pages |
| Navigation | `LeftRail`, `useNavigationGeometry`, compact shadcn `Sheet`, and History API query routes |
| Styling | Tailwind 4, shadcn wrappers, `globals.css`, `workstream-shell.css`, and focused component CSS |
| Integrations | Existing lazy `SettingsOverlay` and ICUHUB account, connector, credential, consent, and callback flows |

The normal desktop shell fills the viewport with a 54px header and a 70px minimized navigation rail. It has no persistent status bar or minimized-page dock. Compact layouts use modal navigation and an 8px shell inset. These are CSS behaviors, not agent-controlled geometry.

## Workstream state contract

`WorkstreamState` is schema version 2 and contains a workstream list plus `activeWorkstreamId`. Each workstream stores:

| Field | Purpose |
| --- | --- |
| `id`, `moduleId`, `title`, timestamps | Stable identity, module ownership, display name, and recency |
| `sessionId` | Selected generic objective session, or null for a new conversation |
| `bound` | Bound investigation id and title when one exists |
| `draft` | Objective composer draft |
| `activeSurface` | `chat`, `page`, or `specialist` |
| `page` | Registry key, section, entity binding, window kind, and fullscreen state |
| `specialist` | VR or malware investigation, branch, title, and independent draft |

The reducer supports explicit add, select, select-latest, close, rename, session, bind, draft, surface, page, and specialist actions. Selecting a module resumes its most recently updated workstream. Only New creates another objective. Closing a tab affects that tab alone.

State is serialized to local storage under `aila.workstreams.v2:<encoded-user-id>`. A user switch therefore does not inherit another user's objectives. Navigation width and minimized state use a separate per-user `aila.navigation.geometry.v1` key. Storage failures leave the in-memory shell usable; they do not fabricate server persistence.

### Focused surface behavior

- A new workstream opens a centered, module-aware objective composer with no default dashboard, widget, or recent-items surface.
- Opening a page replaces the visible surface. The objective session and draft remain stored.
- Returning to chat preserves the current page object for later use.
- Page identity is stable at `<workstream-id>:page`; nested section changes do not create additional shell windows.
- A specialist has its own draft and branch identity. Switching to it does not merge its transcript with the objective session.
- Send locks survive workstream tab switches. Expected-draft checks prevent completion of an older send from clearing newer text.

## Objective chat

`WorkstreamChat` uses assistant-ui `Thread` and `ThreadList` inside `AssistantRuntimeProvider`. `useExternalStoreRuntime` and `useExternalMessageConverter` project existing AILA data into assistant-ui messages and thread-list operations.

The objective adapter preserves:

- listing, selecting, creating, renaming, archiving, unarchiving, deleting, and exporting sessions;
- paginated message history and projected active or latest turns;
- SSE-driven refetch and resynchronization for turn, question, and operation events;
- explicit message submission, idempotent create/send behavior, retry, and cancellation;
- staged attachments with readiness, removal, and bounded binary handling;
- operation action cards, approval dialogs, secret and binary inputs, and wizard handoffs;
- pending session questions with selected options or free-form answers;
- optimistic local presentation only where it is reconciled against durable server messages and turn state.

A generic session is created or posted to only after explicit user input. Workstreams do not silently borrow another objective's session. The thread-list adapter supports regular and archived sessions, while compact layouts present history in a dialog.

Unsupported assistant-ui actions must not be exposed as decorative controls. Errors remain visible with retry paths where the API supports them. A local optimistic row is not represented as a completed backend result.

## Specialist steering

The same chat component has a specialist mode for real VR and malware branches. The operator selects a branch from the bound investigation. The UI then:

1. Loads the module's branch inventory.
2. Verifies that the selected branch still exists.
3. Filters the investigation transcript to that branch.
4. Sends steering through the existing VR or malware message hook with the investigation and branch ids.
5. Restores the draft on a failed send when the same specialist context is still active.

Missing inventory, unknown branches, and transcript failures are errors, not empty conversations. The branch id remains visible. Specialist mode does not reuse the objective session's thread list, attachments, generic turn state, or operation review.

## Navigation and browser history

The navigation drawer retains module pages, direct lists, wizards, pinned work items, administrator categories, role restrictions, and user settings. Desktop width is adjustable from 240 to 480px with pointer input or keyboard arrows, Home, and End. Compact navigation is an ephemeral accessible sheet with focus containment and invoker restoration.

Workstream tabs support automatic arrow, Home, and End selection, Delete to close, and double-click or F2 to rename the active tab. Non-active tabs can expose queued, running, cancelling, or waiting-for-user activity from their session state.

The shell uses the History API and query strings rather than a router dependency:

| Query key | Restored state |
| --- | --- |
| `module`, `page`, `section`, `entity` | Registered page, nested workflow, and bound object |
| `workstream` | Selected objective tab |
| `thread` | Generic session when objective chat is focused |
| `specialist`, `entity`, `branch` | Specialist module, investigation, and branch |

`pageHistory.ts` removes and rewrites only known route keys, preserving unrelated parameters and the URL hash. Invalid registry keys, module mismatches, and invalid required investigation entities produce the registered not-found page. Page-local route grammars remain inside the owning page, such as the Agent Endpoint Test stage, assessment, and attempt route.

## Structured pages and operations

Configured collections use `DataPage` through a lazy configuration boundary. Complex workflows use lazy bespoke pages and `ConsoleWindow`. Both receive the same page contracts and deep-link behavior.

AG Grid supports dense campaign collections, XYFlow supports campaign relationships, and Monaco supports self-hosted code viewing and workbenches. These are specialized module surfaces, not alternate shell frameworks. assistant-ui is likewise confined to the shared chat experience rather than duplicated per module.

Operation review stays explicit. Approval, secrets, binary files, recurrence, and irreversible actions use their existing backend contracts and controls. The UI does not silently broaden scope or treat a reviewed draft as an executed operation.

## Authentication, scope, and ICUHUB

Access tokens live in memory. Startup restores them through the refresh cookie, and concurrent 401 responses share renewal. Explicit team scope is session-scoped and included through the API client's team header; identity or scope changes invalidate operations that must not cross generations.

The settings overlay preserves ICUHUB sign-in, signup, verification, recovery, consent, account linking, connector configuration, credential management, and health validation. Browser-direct ICUHUB calls use the existing short-lived token transport. AILA does not turn vendor credentials into workstream state or place them in deep links.

Callback handling preserves required URL capabilities. Verify and recover flows open settings early without discarding their parameters; other callback cleanup retains the hash according to the existing flow contract.

## Presentation and accessibility

The active AILA palette feeds both product CSS and shadcn semantic tokens. Locally hosted Familjen Grotesk, Monaspace Xenon, and Apoc Revelations provide sans, mono, and display roles. No remote font runtime is required.

The shell and module pages must preserve:

- semantic headings, labelled controls, visible focus, and keyboard equivalents;
- dialog and drawer focus containment and restoration;
- live announcements for asynchronous changes without repeated noisy updates;
- distinct loading, error, empty, disabled, partial, and terminal states;
- reduced-motion and forced-colors behavior;
- narrow-screen stacking and coarse-pointer target sizing where implemented;
- readable evidence and bounded scrolling rather than clipped raw payloads.

Themes change semantic tokens, not authorization, severity meaning, or workflow state. Never use color as the only status indicator; shared badges pair tone with labels and icons.

## Implementation boundaries

Do not introduce:

- per-module frontend packages or a second router;
- split-pane collections, agent-selected layouts, or a hidden layout transaction protocol;
- a bespoke replacement chat shell when extending assistant-ui behavior;
- an external-store adapter that bypasses AILA query hooks or backend operation review;
- decorative buttons, fake notification counts, fabricated branch activity, or inferred completion;
- a second theme token system or hardcoded per-page palette;
- credentials or secret values in local storage, query strings, or rendered exports.

## Verification map

Existing focused tests cover the reducer and persistence, tabs, workstream chat and turn projection, browser history, navigation geometry, registries, module workflows, assistant-ui elements, and specialized viewers. When changing the shell, verify the relevant behaviors with Vitest and Testing Library:

| Change | Required behavioral coverage |
| --- | --- |
| Workstream lifecycle | Latest-module resume, explicit New and Close, rename, per-user restore, and draft survival |
| Surface selection | Only the active surface mounts; page and specialist objects survive chat focus |
| Objective chat | Session operations, send/cancel/retry, attachments, questions, operation review, and SSE reconciliation |
| Specialist chat | Branch validation, branch-only transcript, targeted steering, and failure recovery |
| Navigation | Deep-link restore, Back behavior, invalid routes, keyboard tabs, compact focus, and drawer resizing |
| Module page | Registry resolution, typed API state, nested routes, errors, empty data, and confirmed mutations |

Use the frontend commands and dependency rules in [FRONTEND_MODULE_STANDARD.md](FRONTEND_MODULE_STANDARD.md). No database migration is required for browser-only workstream or navigation state changes.
