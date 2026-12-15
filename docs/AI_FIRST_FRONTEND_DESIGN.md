# AI-First Cyber-Operations Frontend Design

Status: **elicitation in progress; not approved for implementation**

This document records binding product and interface decisions for the AILA frontend redesign. It is updated after each operator decision. Unsettled questions remain explicit rather than being filled in by implementation assumptions.

## 1. Product thesis

AILA is an AI-orchestrated security workbench. Chat expresses intent; investigations, integrations, targets, evidence, exports, and approvals are durable objects the conversation can operate on.

The initial audience is the security operator. Modules form the primary left-navigation hierarchy; workstreams remain the durable unit of objectives and execution. Chat may orchestrate across modules without forcing users through module-by-module workflows.

Representative requests:

- Wire an SSH integration and use it for forensics.
- Retrieve Archer GRC risk records related to a CVE and export a full PDF.
- Analyze an APK and produce a full MASVS assessment.
- Pentest a domain and expand when additional authorized reach is established.
- Retrieve investigation results, steer active work, and open detail surfaces.

## 2. Binding decisions

| ID | Decision | Binding outcome |
| --- | --- | --- |
| D1 | AI-first for security operators | Chat is the default command surface. Controls and options appear when the current task needs them. Minimalism does not remove evidence, state, or control. |
| D2 | Durable workstreams | A workstream contains its objective, conversation, targets, specialist operations, evidence, artifacts, approvals, and history. Quick questions may remain lightweight conversations. |
| D3 | Near-literal Tern workflow for cyber operations | Use the actual supplied Tern UI screenshots as reference: top session tabs, heterogeneous split panes, independent agent composers, grids for parallel agents, contextual navigation, and on-demand selectors. Do not use the Tern marketing site as the layout reference. |
| D4 | Agent-managed spatial orchestration | The agent may open, split, rearrange, and close panes as the workflow evolves. Layout is not a fixed three-pane template. |
| D5 | Full agent focus autonomy | The agent may bring panes forward for routine or blocking work. Focus transitions must be visible and reversible with Escape. Focus control never authorizes the action inside a pane. |
| D6 | Midnight Cloud 8 preserved | Keep the existing charcoal/cream/pink palette, status colors, theme metadata, and Familjen/Apoc/Monaspace font system. Adapt Tern geometry inside AILA's identity rather than replacing the palette. |
| D7 | IBM Carbon is the design-system authority | Use Carbon primitives, role-based tokens, grid, spacing, typography roles, and accessibility behavior. Use Carbon for AI for AI presence and explainability. Custom CSS is restricted to pane orchestration and cyber-specific surfaces Carbon does not provide. |
| D8 | Orchestrator plus specialist conversations | The main workstream pane owns the objective. Specialist panes may open with independent transcripts and composers for parallel investigation and targeted steering. |
| D9 | Module-oriented left navigator | The left tree exposes the module hierarchy as the primary browsing navigation. This supersedes the earlier anti-module-rail assumption. Workstream tabs and cross-module chat remain separate from module browsing. |
| D10 | Module selection creates or switches workstreams | Selecting a module creates or switches to a module-scoped workstream with its own top tab. The current workstream remains intact; module browsing never silently replaces it. |
| D11 | Latest active module workstream resumes | Selecting a module resumes its most recent unfinished workstream. An explicit New action creates another objective; history does not automatically proliferate tabs. |
| D12 | Minimal empty workstream | A new module-scoped workstream shows the module tree and a centered composer with module-aware prompting, attachment/target controls, and on-demand model/role selection. No dashboard, recent-items table, feature cards, or secondary panes. Structure approved; copy simplified by D13. |
| D13 | Terse single-level copy | No eyebrows, sub-text, sub-headings, or H1/H2 stacks. Use one text level for an idea and the shortest wording that communicates it. Remove explanatory filler from every surface. |
| D14 | Attention-driven disclosure | The default active workstream shows only its objective and minimal operation state. Specialist findings, artifacts, evidence, and raw logs open on demand and take focus, except where the preserved Investigation Details panel already exposes them under D24. |
| D15 | Detail views retain subject and state | Every detail surface identifies its target or artifact, its relationship to the workstream, completed phases, current work, and pending work. A finding list without target and execution context is invalid. |
| D16 | Universal target workbench | The detail surface is a target workbench, not a MASVS or finding-list application. Each target exposes its module-specific result domains through focused views. MASVS is only one malware result view; VR and other modules retain their full domain objects. |
| D17 | Target overview shows state and domains | Opening an existing target shows its identity, completed/current/pending phases, and a compact result-domain index. Domain contents open only after selection; no full-result dashboard. |
| D18 | Existing domain objects and lists are preserved | Preserve Workspace → Target → Investigation and direct clickable lists for each. A workstream is the live pane/tab orchestration context, not a fourth persisted domain object. |
| D19 | Wizards and structured module surfaces are preserved | Existing wizards, data lists, forms, and module detail surfaces remain directly accessible and can open in focused panes. AI chat complements them rather than replacing structured workflows. |
| D20 | Use the best modality for each task | Use chat for intent, ambiguity, cross-module orchestration, and steering. Use clicks, forms, wizards, and direct manipulation for options, structured parameters, comparisons, bulk work, and approvals. Both operate on the same objects and state. |
| D21 | Library plus current module tabs | Superseded by D22. The generic Library label is rejected as unclear and unnecessary. |
| D22 | Preserve the complete current navigation | Keep the existing module rail, every module page/tab and label, live/pinned work list, admin settings and all categories/role gates, and user settings. Direct object lists open through the current module pages. Do not introduce a generic Library or remove current navigation entries. |
| D23 | Navigation is a minimized drawer | Navigation is minimized by default and opens as a drawer containing the complete D22 navigation. Minimization changes presentation only, never available entries or role gates. |
| D24 | Investigation Details remains 100% intact | Preserve the existing Investigation Details panel and all of its execution, agent/tool activity, and backstage state. The target overview is additive and does not replace, reduce, or restructure this panel. |
| D25 | Navigation is resizable and expandable | The navigation rail is minimized by default, opens as a drawer, has a draggable resize handle, and retains expandable sections. Persist width and minimized state per user; expose equivalent keyboard resizing and preserve all navigation entries. |
| D26 | Carbon AI Chat components only | Use React primitives from `@carbon/ai-chat-components`; AILA owns workstream, session, transcript, and pane state. Do not embed the full opinionated chat application. Set `IBM_TELEMETRY_DISABLED=true` for CI and container dependency installs. |
| D27 | No additional execution friction | Do not add plan review, risk tiers, approval gates, babysitting prompts, or per-workstream execution modes. Preserve the current operation and X-Ray behavior exactly; the redesign adds no confirmation layer. |
| D28 | Existing detail behavior and provenance remain intact | Evidence, exports, vendor consoles, raw logs, and investigation details keep their current surfaces, provenance, and open behavior. Workstreams link to those surfaces rather than introducing replacement viewers or workflows. |
| D29 | Quiet adaptive presentation | Desktop navigation starts minimized and panes may split. Compact layouts use the existing modal drawer and show one focused pane at a time. Respect reduced motion, preserve keyboard/focus behavior, and use no decorative animation or glow. |
| D30 | Reference comps approved | The minimized-shell empty, active VR workstream, and VR target-overview comps are approved design references. Existing module surfaces and X-Ray remain intact. |

## 3. Safety and continuity invariants

- Pane operations are recorded in workstream history and are reversible.
- User-pinned panes and unsaved user input cannot be destroyed by agent layout decisions.
- A blocking approval remains visible until resolved, even when the user navigates elsewhere.
- Agent focus or pane management never constitutes approval of an operation.
- Users can target a specialist directly through that pane's composer.
- Current state and pending decisions must be visible without rereading the full conversation.
- AI-generated content uses Carbon's AI label and explainability path; AI glow is semantic and never decorative.
- Module navigation must not force users into module-by-module execution when an objective spans domains.
- No KPI-card dashboard or arbitrary replacement theme is introduced by this redesign.

## 4. Tern-to-AILA surface mapping

| Tern surface | AILA cyber-operations equivalent |
| --- | --- |
| Top tabs | Workstream and session switching |
| Orchestrator agent pane | Objective-level conversation and delegation |
| Additional agent panes | Parallel specialist branches or another workstream |
| Per-agent composer | Targeted steering without changing the active pane |
| Terminal pane | Live operation output, raw evidence, or execution log |
| File tree | Module hierarchy for browsing; selected module content opens in contextual panes |
| Settings pane | Contextual integration or workstream configuration |
| Model/capability picker | Model, role, and execution-policy selection on demand |
| Picture-in-picture tools | Vendor consoles, evidence viewers, reports, and interactive detail surfaces |

### Target workbench result domains

The target workbench selects relevant domains; it does not force every module into a finding list.

| Domain | Examples of focused target views |
| --- | --- |
| Vulnerability research | Hypotheses, evidence, variants, validation, target profile, conversation, reports |
| Malware | Capabilities, indicators, findings, MASVS/compliance, artifacts, reports |
| Forensics | Timeline, artifacts, leads, answers, evidence, reports |
| Pentest | Targets, attack paths, operations, findings, evidence, reports |
| Vulnerability | Scans, CVEs, remediations, evidence, reports |
| Integrations | Connections, vendor records, operations, exports |
| Cross-module workstreams | Objective, targets, specialists, operations, shared artifacts, approvals, history |

Only the currently requested result domain occupies the focused detail surface. The target header retains identity and execution state across domain changes.

### Preserved investigation runtime

VR's `XRayPage` remains intact: Overview, Records, Graphs, Oracle, and Finding layouts; specialist turns and expanded reasoning/tool input/output; branch operations; dispatch state; MCP-call logs; governance approvals; run controls; and operator steering. `VRTargetDetail` remains a separate target-level surface. New target overviews and workstream panes link into these surfaces rather than replacing them.

## 5. Carbon component and token architecture

| Surface | Carbon primitives | Existing/custom boundary |
| --- | --- | --- |
| Shell and navigation | `Header`, `HeaderName`, `HeaderMenuButton`, `SideNav`, `SideNavItems`, `SideNavLink`, `SideNavMenu`, `IconButton` | Extend `App` and `LeftRail`; preserve every `MODULES`/`ADMIN_CATS` entry and role gate. Only drag/keyboard resize geometry and persistence are custom. |
| Workstream tabs | `Tabs`, `TabList`, `Tab`, `IconButton`, `OverflowMenuVertical` | AILA owns durable objective binding, latest-active resume, history, and lifecycle. |
| Orchestrator and specialist chat | `@carbon/ai-chat-components` React chat shell, messages/transcript, prompt line, reasoning steps, tool-call data, workspace shell | Independent pane instances; AILA owns all session and transcript state. No full chat application controller. |
| AI identity and explanation | `AILabel`, `AILabelContent`, `AILabelActions` | Only genuine AI-generated content receives AI identity/glow. |
| Split/grid panes | `Grid`/`FlexGrid`, `Column`, `Stack` for ordinary alignment | Carbon has no docking/splitter or agent layout-command primitive. Pane geometry, focus history, undo, and safety policy remain custom shell behavior around existing `ConsoleWindow` hosts. |
| Target phases | `ProgressIndicator`, `ProgressStep`, `InlineNotification`, semantic `Tag` | Stage applicability and failure text remain module-derived. |
| Result-domain index | `ContainedList`, `ContainedListItem`, `Tag`; `Tabs` only where tabs are the best task modality | Selection opens one existing focused domain view while retaining target identity and state. |
| Lists and filters | Existing Carbon `Table` family, `Pagination`, `Search`, `Select`, `Button`, `ButtonSet` | Retain `DataPage`, `RowTable`, `FilterBar`, sorting, grouping, keyboard activation, and bulk actions. |
| Forms and structured workflows | `Form`, `TextInput`, `TextArea`, `NumberInput`, `Checkbox`, `Select`, `ComboBox`, `MultiSelect`, `ProgressIndicator` | Preserve every current form/wizard and workflow name; replace custom controls only where Carbon supplies equivalent behavior. |
| Settings and approvals | Existing `SideNavMenu`, `SideNavLink`, `Modal`/`ComposedModal`, `InlineNotification`, `Button` | User/admin entries remain unchanged. Blocking approvals persist across navigation. |
| Investigation runtime | No migration | `XRayPage` and `pages/xray/*` remain 100% intact, including private focus, drawers, layouts, steering, and approvals. They are hosted/opened, not redesigned. |

### Token rules

- Keep Midnight Cloud 8 and the existing `--cds-*` role mappings in `globals.css`; do not introduce a second token system.
- Keep Carbon font roles mapped to Familjen, Apoc, and Monaspace through `carbon.scss`.
- Use Carbon spacing, type, motion, layering, focus, and role tokens. Custom CSS is limited to pane geometry and cyber-specific visualizations with no Carbon equivalent.
- Do not infer a new palette from comps. Comp colors approximate the existing theme; implementation uses semantic roles.
- Install `@carbon/ai-chat-components` through the pnpm catalog and declare it in `frontend/package.json`. Set `IBM_TELEMETRY_DISABLED=true` for CI/container installs.

These are design constraints, not evidence that implementation has started.

## 6. Research notes

### Cyber situational awareness

[Jiang et al., Systematic Literature Review on Cyber Situational Awareness Visualizations](https://arxiv.org/abs/2112.10354), reviewing 54 studies, distinguishes perception, comprehension, and projection. Many interfaces stop at displaying data. AILA must expose what a result means, what requires action, and what may happen next, not merely show statuses.

### Professional-interface scaffolding

[Liu and Sra, Designing Scaffolded Interfaces for Enhanced Learning and Performance in Professional Software](https://arxiv.org/abs/2505.12101) reports reduced task load from task-relevant tools, workflow-stage organization, and user-selectable progressive disclosure. This supports contextual controls, not separate novice and expert products or universal wizards.

### Security-product visualization

[Graham et al., Developing Visualisations to Enhance an Insider Threat Product](https://arxiv.org/abs/2109.08445) iterated with security analysts. Analysts rejected unexplained visual clustering, prioritized concrete inspection and finding tasks, and valued restorable investigation history. Visual sophistication must earn its place through operator tasks.

### Intermittent attention and persistent tasks

[Jin et al., Calm Agent](https://arxiv.org/abs/2611.32009) separates Delegate, Adjust, and Check around a persistent task representation. Users should return directly to state and controls rather than reconstructing state from chat history.

### Structured human-agent interaction

[Xie and Xie, Software as Content](https://arxiv.org/abs/2603.21334) identifies linear text, invisible options, and ephemeral state as chat limitations. It supports persistent bidirectional task surfaces while retaining natural language for nuanced intent. AILA panes must be interactive work surfaces, not rendered chat attachments.

### Nonlinear conversation organization

[Amin et al., Conversations in Space](https://arxiv.org/abs/2605.15848) found that long linear conversations lose overview while ordinary chat remains preferable for quick requests. AILA should not replace every conversation with a graph or canvas.

### Primary interface and design-system references

- [Tern behavior documented by OMP](https://omp.sh/docs/tern): live agent cards, targeted steering, plan review, split panes, browser surfaces, and restorable session state.
- Operator-supplied Tern UI screenshots, 2026-12-14: authoritative visual references for this redesign.
- [IBM Carbon for AI](https://www.carbondesignsystem.com/building-blocks/foundations/carbon-for-ai): AI identity, labels, explainability, chat framework, and accessibility.
- [IBM Carbon theming](https://www.carbondesignsystem.com/building-blocks/foundations/themes/overview): roles remain stable while theme values change.
- [Carbon AI Chat](https://github.com/carbon-design-system/carbon-ai-chat/tree/main/packages/ai-chat) and [reusable chat components](https://github.com/carbon-design-system/carbon-ai-chat/tree/main/packages/ai-chat-components): React chat shell, transcript, prompt, reasoning, tool-call, and workspace primitives are available separately from the full opinionated application.
- [IBM Telemetry collection and opt-out](https://github.com/ibm-telemetry/telemetry-js/tree/main#opting-out-of-ibm-telemetry-data-collection): instrumented packages collect build-time CI/container metrics by default; `IBM_TELEMETRY_DISABLED=true` disables collection. This is a prerequisite for either Carbon AI Chat package.

## 7. Rejected or unsupported directions

- A generic admin dashboard with a chat panel added.
- A single endless global conversation for all security work.
- Treating every backend capability as a separate destination; the approved module navigator remains curated.
- Replacing conversation with a node graph everywhere.
- Hand-rolled chat and form components when supported Carbon components fit.
- AI-generated layout changes without history, focus recovery, or protection of user-owned state.
- Showing transcript, specialist status, findings, and raw logs together by default; the first active-workflow comp was rejected for this reason. The intact X-Ray surface under D24 is exempt.
- Generic Library navigation, Wizards navigation buckets, omitted user/admin settings, and orphaned finding lists without target/execution context.
- Additional plan review, risk-tier approvals, babysitting prompts, or execution-mode selection.
- Eyebrows, sub-text, sub-headings, H1/H2 stacks, and explanatory filler.
- Treating visual effects as proof of a modern or usable interface.
- Treating the Tern marketing page as the product UI reference.

## 8. Task-based design acceptance criteria

| Scenario | Passing behavior |
| --- | --- |
| Start a new objective | Selecting a module resumes its latest active workstream. Explicit **New** creates another objective with only the centered composer and on-demand target controls. |
| Resume and switch work | Top tabs preserve each objective, transcript, pane arrangement, draft input, and current objects. History does not create tabs automatically. |
| Browse existing objects | Opening the navigation drawer exposes every current module page. Workspaces, Targets, Investigations, and all other current lists remain directly clickable without chat. |
| Use current structured workflows | Existing forms, lists, wizards, settings, admin pages, role gates, and module tabs retain their current names and behavior. |
| Adjust navigation | Navigation starts minimized. The drawer exposes the full current rail; drag and keyboard resizing work; width and minimized state survive reload. |
| Inspect a target | Target identity, completed/current/pending phases, and relevant result domains are visible. Selecting a domain opens its existing focused surface without losing target context. |
| Inspect investigation execution | Opening X-Ray presents the current five layouts, specialist turns, tool I/O, dispatch/MCP state, run controls, governance, and steering unchanged. No content is collapsed into the new overview. |
| Steer a specialist | A specialist pane has its own transcript and composer. Direct steering targets that branch while orchestrator objective state remains coherent. |
| Arrange panes | User or agent can open, split, focus, rearrange, and close panes. Agent focus is visible and reversible with Escape; pinned panes and unsaved input cannot be destroyed. Layout history supports undo. |
| Use the best task modality | Options, comparisons, bulk work, forms, and existing operational flows remain click-driven. Chat and direct manipulation operate on the same objects and state. |
| Continue existing execution | No new plan review, approval, risk-tier, babysitting, or execution-mode step appears. Current operation behavior is unchanged. |
| Open evidence and exports | Evidence, exports, vendor consoles, raw logs, and investigation details use their existing surfaces and retain their current provenance and open behavior. |
| Restore after reload | Workstream tabs, active objects, pane layout, navigation geometry, and unsaved composer input restore without reconstruction from chat history. |
| Use compact layouts | At the existing compact breakpoint, navigation becomes the current modal drawer and one focused pane remains usable without horizontal page overflow. |
| Use keyboard and assistive technology | All tabs, drawer items, resize handles, panes, composers, lists, and controls have Carbon focus/keyboard behavior and accessible names. Reduced-motion preference disables nonessential transitions. |
| Preserve Midnight Cloud 8 | Carbon role mappings and Familjen/Apoc/Monaspace remain intact. No replacement palette, decorative AI glow, or parallel component system appears. |
| Disable IBM build telemetry | CI and container dependency installation runs with `IBM_TELEMETRY_DISABLED=true`; adopting Carbon AI Chat components introduces no telemetry-enabled install path. |

## 9. Implementation record

The approved design is implemented on `dev` for release `0.6.157`.

- AILA owns per-user workstream, session, binding, pane, draft, and layout-history state. Carbon AI Chat supplies React presentation primitives, not the application controller.
- Dante returns bounded structured layout actions through synchronous and streaming session responses. The shell validates registry keys, bound investigations, protected panes, complete pane order, and edited-page guards before applying a transaction.
- Specialist panes use their own module's investigation transcript and steering contracts. Branch inventory is checked before a specialist transcript or composer is enabled.
- Navigation starts minimized, retains the complete existing rail and role gates, persists its width and investigation pins per user, and supports pointer and keyboard resizing.
- Existing widget layouts render when no module page is focused. Settings, docs, notifications, forms, wizards, and browser history remain available.
- `XRayPage` is unchanged. The existing X-Ray shell consumes active-pane context only to prevent inactive mounted instances from handling keyboard commands.
- Carbon chat is lazy-loaded. Manual chunk groups separate React, Carbon React, shared Lit, and the Carbon chat CodeMirror runtime so the optimized module graph remains acyclic and valid.
- Workstream and navigation geometry use browser localStorage. Layout directives are transient response data. No database migration is required.

Verification combines focused behavior tests, static quality gates, the production build, and Chromium inspection of the optimized frontend. Browser data is supplied by an explicitly disclosed frontend-only network fixture; it is not evidence of live backend, database, identity-provider, or vendor behavior.
