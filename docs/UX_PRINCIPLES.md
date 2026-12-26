# AILA UX Constitution

## 1. Authority, scope, and conformance language

This is the normative user-experience contract for the AILA console. It applies to every runtime page, wizard, widget, overlay, drawer, dialog, table, detail view, and asynchronous state. **MUST** and **MUST NOT** are release requirements; **SHOULD** is a strong default that requires a documented task-based exception.

AILA adopts [WCAG 2.2 Level AA](https://www.w3.org/TR/WCAG22/) as its accessibility floor and the [WAI-ARIA Authoring Practices Guide (APG)](https://www.w3.org/WAI/ARIA/apg/) for interaction behavior. ARIA semantics do not implement keyboard behavior by themselves; the [APG keyboard-interface guidance](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/) is therefore part of the implementation contract.

[Nielsen's ten usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) and [Shneiderman's Eight Golden Rules](https://www.cs.umd.edu/~ben/goldenrules.html) govern evaluation and design judgment. They do not replace WCAG success criteria.

### Product targets versus WCAG mandates

| Requirement | Authority |
|---|---|
| WCAG 2.2 AA conformance, including keyboard access, visible focus, 4.5:1 normal-text contrast, 3:1 large-text and meaningful non-text contrast, 200% text resize, reflow, status messages, and error identification | **WCAG mandate** |
| At least 24 by 24 CSS px pointer targets, unless a precise [WCAG 2.5.8 exception](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) applies | **WCAG mandate** |
| Focused content at least partially unobscured, per [WCAG 2.4.11](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html) | **WCAG mandate** |
| 14 px operational text, 16 px narrative text, 12 px metadata-only text, a 4 px spacing foundation, 32/40 px rows, and 25-row pagination | **AILA product targets**, not WCAG font-size, spacing, row-height, or pagination mandates |
| 44 by 44 CSS px coarse-pointer targets | **AILA product target**, aligned with the stricter [WCAG 2.5.5 AAA target](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html) |
| A solid 2 CSS px focus perimeter with at least 3:1 focused/unfocused contrast | **AILA product target**, adopting the stricter [WCAG Focus Appearance AAA concept](https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html); AA itself requires visible focus but not this exact geometry |
| Testing at 320, 768, 1024, and 1440 CSS px, all themes, and populated long-content states | **AILA release matrix**. WCAG's specific reflow test remains 320 CSS px equivalent, including 1280 px at 400% zoom |

A product target may exceed WCAG, but no product target may be used to waive an AA criterion.

## 2. Task-first hierarchy and recognition

Every investigation, finding, target, sample, and operational record MUST answer, in order:

1. **What is it?** Use a human-readable title or resource name, affected asset, and stable record identity.
2. **How important is it?** Show severity or risk and confidence as separate facts where available.
3. **What is happening now?** Show workflow state, current stage, freshness, and any operator dependency.
4. **What needs attention next?** Provide one visually dominant valid primary action and clear secondary actions.

The strongest emphasis belongs to actionable risk, active failure, and the next decision, not navigation, decorative metrics, internal IDs, or implementation metadata. Internal serializer fields, queue fields, and correlation data belong in technical details. Exact timestamps, identifiers, evidence, and raw values remain retrievable and copyable.

Use proximity, similarity, and named regions to make relationships explicit. Labels, help, and errors stay adjacent to their controls; actions stay beside the object or selection they affect. Equivalent concepts receive equivalent treatment, and one visual treatment never represents incompatible actions. Visual grouping MUST have equivalent headings, lists, labels, table headers, or ARIA relationships under [WCAG 1.3.1](https://www.w3.org/WAI/WCAG22/Understanding/info-and-relationships.html). See NN/g on [visual hierarchy](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/), [proximity](https://www.nngroup.com/articles/gestalt-proximity/), and [common region](https://www.nngroup.com/articles/common-region/).

Recognition is the baseline, not an expert shortcut:

- Keep record identity, target, severity, state, and active filters visible across detail panels and related views.
- Show active filters as labelled, removable values with result counts and **Clear all**.
- Preserve and summarize earlier choices throughout a wizard; Back/Next never erases them.
- Give unfamiliar icons visible labels. Every icon-only control still needs an accessible name.
- Command palettes and shortcuts supplement visible menus, labels, saved views, and recent records. They never become the only discovery path.

This implements Nielsen's recognition-over-recall and minimalist-design heuristics and Shneiderman's reduce-short-term-memory-load rule. See NN/g's [recognition and recall guidance](https://www.nngroup.com/articles/recognition-and-recall/).

## 3. Typography, language, spacing, density, and focus

### Type roles

| Role | AILA product target | Use |
|---|---|---|
| Narrative | At least **16 CSS px**, approximately 1.5 line height, normally at most 80 characters per line | Remediation, reports, documents, explanations, and long descriptions |
| Operational | At least **14 CSS px** | Tables, forms, controls, status, errors, detail values, filters, and ordinary body copy |
| Metadata | At least **12 CSS px**, and only for secondary metadata or helper text | Secondary timestamps, source labels, and nonessential supporting context; never the only presentation of an error, action, status, or essential value |
| Code and identifiers | Operational minimum applies | Actual code, commands, payloads, logs, paths, hashes, stack traces, and exact IDs |

Use `rem`-based typography so browser settings work. Sans-serif is the default for prose, labels, navigation, buttons, tabs, and headings. Monospace is restricted to code-like machine values and exact identifiers, never ordinary prose or chrome. Headings keep semantic levels independent of visual size.

Use mixed or sentence case for headings, labels, tabs, buttons, badges, and sentences. Preserve technical capitalization such as CVE, CVSS, SHA-256, and API. Do not set navigation, paragraphs, or whole badge vocabularies in all caps. Do not use thin or condensed faces for glanceable alerts. These choices follow PatternFly's [14 px body and 12 px helper roles](https://www.patternfly.org/foundations-and-styles/typography/) and NN/g's [glanceable-font research](https://www.nngroup.com/articles/glanceable-fonts/); the exact AILA sizes remain product targets.

Left-align prose and identity. Right-align comparable numbers with consistent precision and `font-variant-numeric: tabular-nums`. Never shrink text to fit. Reflow, wrap, reprioritize, disclose, or locally scroll instead. Truncated identifiers require a keyboard-accessible full-value reveal and copy action.

Text MUST meet [4.5:1 normal-text and 3:1 qualifying large-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html); meaningful control boundaries, states, icons, and chart elements MUST meet [3:1 non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Color is never the only signal under [WCAG 1.4.1](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color). Content MUST survive [200% text resize](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html) and the [WCAG text-spacing overrides](https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html) without clipping or loss.

### Spacing, rows, targets, and focus

- Use a **4 px spacing foundation**: 4, 8, 12, 16, 24, 32 px and so on. Prefer whitespace over nested borders. This follows Fluent's [4 px layout foundation](https://fluent2.microsoft.design/layout).
- Provide two shared table densities: **32 px compact** and **40 px comfortable** rows, with consistent header, toolbar, and pagination sizing. Carbon documents the same [32/40 px row model](https://carbondesignsystem.com/components/data-table/usage). Compact density is for simple high-volume text, not rich multiline evidence.
- Every pointer target MUST be at least **24 by 24 CSS px** or satisfy a WCAG 2.5.8 exception. Coarse-pointer controls have a **44 by 44 CSS px product target**. Row height does not substitute for target measurement, and compact mode is not an exception.
- Every keyboard-focused component has a clearly visible, unclipped **2 CSS px perimeter or equivalent-area indicator**, with at least 3:1 focused/unfocused contrast. Focus and selection remain visually and behaviorally distinct.
- Sticky headers, action bars, notifications, and drawers MUST use suitable scroll padding or layout so focused elements remain unobscured.

Density comes from column prioritization, alignment, stable geometry, saved configurations, and progressive disclosure, never smaller text, weaker contrast, or precision-only controls.

## 4. Semantic status, severity, progress, and live updates

**Severity** expresses potential impact or risk. **Status** expresses workflow or execution state. **Confidence** expresses evidentiary certainty. They are separate labelled concepts and MUST NOT share an ambiguous badge, icon, color scale, or sort meaning. For example, **Critical severity** and **Running status** are not interchangeable. PatternFly's [status and severity guidance](https://www.patternfly.org/patterns/status-and-severity/) likewise requires text, color, and icon rather than color alone.

Every asynchronous operation exposes named pending, success, failure, cancellation, and waiting-for-input states as applicable. Show the current stage, last successful update, and durable outcome. A toast is never the only record of completion or failure.

Live updates MUST NOT silently reorder rows, change tabs, clear selection, move focus, or shift the content being read. For changing queues and results:

- Prefer a stable **N new results, refresh** affordance or explicit pause/update-frequency control.
- Preserve selection, sort, filters, reading position, and record identity when updates are applied.
- Expose freshness while paused and mark data stale after a failed refresh.
- Announce concise state changes through an appropriate status region without moving focus; do not announce every streaming log line. Follow [WCAG 4.1.3](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html) and [2.2.2 Pause, Stop, Hide](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide).

As product feedback targets, acknowledge selection within 100 ms where technically possible, show working feedback after 1 second, and provide meaningful progress plus a safe exit for operations over 10 seconds. These derive from Nielsen's [response-time limits](https://www.nngroup.com/articles/response-times-3-important-limits/), not WCAG thresholds.

## 5. States, errors, recovery, and user control

Every data region has visually and programmatically distinct states:

| State | Required behavior |
|---|---|
| **First use** | Explain what will appear and give one create/configure action; hide irrelevant result filters |
| **Filtered empty** | State that active filters produced no matches, retain the toolbar and criteria, and offer clear/edit actions |
| **Loading** | Use layout-matched skeletons for initial data-heavy loads; use an inline indicator for a single action or background refresh, not skeleton plus spinner |
| **Error** | Say what failed, retain usable content, and provide a specific recovery action; never present failure as legitimate empty data |
| **Stale** | Keep the last good data visible, show its last successful update, explain refresh failure, and offer Retry |
| **Partial failure** | Keep successful sections usable and localize the error and retry to the failed region |
| **No access** | Name the missing permission and how to request it |

Use one meaningful `aria-busy` region and one completion/failure announcement rather than an announcement per row. Carbon's [loading](https://carbondesignsystem.com/patterns/loading-pattern), [empty-state](https://carbondesignsystem.com/patterns/empty-states-pattern), and [notification](https://carbondesignsystem.com/patterns/notification-pattern) patterns are the baseline references.

### Forms and recoverable errors

- Every control has a persistent visible label. Placeholder text may show an example but is never the label. Programmatically associate labels, help, and errors.
- Prevent invalid combinations before submission and preview the exact records, count, scope, and consequence of consequential actions.
- Put an error beside its source and provide a linked summary in long forms. Identify the item in text and state a known correction, satisfying [WCAG 3.3.1](https://www.w3.org/WAI/WCAG22/Understanding/error-identification.html) and [3.3.3](https://www.w3.org/WAI/WCAG22/Understanding/error-suggestion.html) where applicable.
- Error copy states **what happened** and **what the user can do next**. A timeout offers Retry with input preserved; a conflict offers review/reload; authorization explains reauthentication or permission; a rate limit states when retry is possible; a partial bulk result identifies successful, failed, and unattempted records.
- Failed validation or transport never clears valid input, filters, or selections. Retry never silently repeats successful destructive operations.
- Correlation IDs, response payloads, and stack traces live in expandable diagnostics, never as the sole primary error.

Prefer undo or restore for routine changes. Irreversible actions use specific confirmation such as **Isolate 18 production hosts**, never a generic **Are you sure?** Routine safe actions do not accumulate confirmation dialogs. This implements Nielsen's error-prevention, recovery, and user-control heuristics and Shneiderman's prevent-errors, easy-reversal, and informative-feedback rules. See NN/g on [error messages](https://www.nngroup.com/articles/error-message-guidelines/) and [confirmation dialogs](https://www.nngroup.com/articles/confirmation-dialog/).

### Dialogs and temporary surfaces

Follow the [APG modal-dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/): accessible name and description, contained Tab order, a visible Close/Cancel control, Escape dismissal where safe, logical initial focus, and focus restoration to the invoker or a logical successor. Never default focus to the destructive response. If the invoker disappears, focus a predictable adjacent record or controlling toolbar, never the document body without reason.

Nonmodal desktop inspection drawers do not trap focus. Full-width small-screen modal drawers do. Do not stack multiple overlay drawers, and use a dialog rather than another drawer for destructive confirmation. Fluent's [drawer guidance](https://fluent2.microsoft.design/components/web/react/core/drawer/usage) is the reference for this distinction.

## 6. Progressive disclosure and technical evidence

Lead with a human summary and decision-relevant fields. Defer advanced query syntax, diagnostics, rare configuration, and raw payloads behind explicit controls such as **View raw event** or **Advanced scheduling**. Disclosure controls are labelled, keyboard operable, expose expanded state, and do not depend on hover.

**Raw JSON is never the default representation of a page, record, detail, wizard review, or error.** Provide structured fields first and an explicit **Raw JSON** view second. The raw view supports exact copy and, where useful, a collapsible tree and field search. JSON export remains available as an export. Actual code, terminal output, prompts, and prose use fit-for-purpose code, log, transcript, or document renderers rather than a generic stringified `<pre>` fallback. Elastic Security's [Overview/Table/JSON alert presentation](https://www.elastic.co/docs/solutions/security/detect-and-alert/view-detection-alert-details) and Sentry's [issue-details hierarchy](https://docs.sentry.io/product/issues/issue-details/) demonstrate this separation.

Progressive disclosure reduces competition for attention; it never deletes evidence, hides current critical state, or separates information that must be compared. Use wizards only for genuinely sequential work, preserve values across steps, and provide a complete editable review before commitment. See Nielsen's original [progressive-disclosure guidance](https://www.nngroup.com/articles/progressive-disclosure/).

## 7. Tables, record inspection, and pagination

Ordinary resource lists use native semantic tables, following the [WAI tables tutorial](https://www.w3.org/WAI/tutorials/tables/) and [APG table pattern](https://www.w3.org/WAI/ARIA/apg/patterns/table/):

- Use `<table>`, an accessible caption or labelled heading, `<th scope="col">` column headers, and one meaningful `<th scope="row">` row header. Lead with a finding, hostname, sample, or record name rather than an opaque UUID.
- Expose one explicit default sort and one active sorted column initially. Show direction visually and with `aria-sort`; keep nulls last and use a stable unique-ID tie-breaker. Sort controls are native buttons operable with Enter/Space.
- Keep row actions visible on pointer, keyboard focus, and touch. Each accessible action name includes record context. No essential action is hover-only, right-click-only, or dependent on an undifferentiated row click.
- Keep headers sticky in long tables. When horizontal scrolling is necessary, keep the identifying column visible where practical and contain scrolling in a labelled, keyboard-reachable table region. Never make the whole page scroll horizontally.
- Use content-based column sizing, readable wrapping, and explicit expansion for full values. Do not give every column equal width or universally ellipsize content.
- Preserve filters, sort, selection, page, and table scroll when inspecting a record.

Use ARIA `grid` only for genuine cell-to-cell interaction, and then implement the complete [APG grid keyboard contract](https://www.w3.org/WAI/ARIA/apg/patterns/grid/). A static table does not make every text cell a Tab stop, and `role="grid"` is never a styling shortcut.

Default management tables to **25 rows** with **10, 25, 50, and 100** choices, persisted per user where preferences are stored. Reset or clamp the page when filters change, show result range/total when available, and place focus at the start of new results after pagination. Use offset pagination for stable sets and previous/next cursor pagination for frequently changing events. Avoid infinite scroll for management tables. These follow Elastic EUI's [pagination guidance](https://eui.elastic.co/docs/patterns/tables/table-pagination/) and GitLab Pajamas' [pagination](https://design.gitlab.com/components/pagination/) and [table guidance](https://design.gitlab.com/components/table/).

On wide screens, record inspection uses a nonmodal side drawer when analysts need to reference other rows. Keep title, selected-row state, and key actions stable. Use inline row expansion only for short supplementary content, and a full page for long investigations or extensive editing. On small screens, inspection becomes full width with an explicit Back/Close path to the preserved list. PatternFly's [primary-detail pattern](https://www.patternfly.org/patterns/primary-detail/design-guidelines/) is the reference.

Do not blanket-convert comparison tables into cards. Use labelled stacked records only when the task is independent record inspection rather than cross-row comparison.

## 8. Tabs and navigation semantics

Tabs are only for a small set of related, mutually exclusive peer panels within the same record or task, such as Overview, Evidence, and Activity. They are not broad page navigation, filters, actions, wizard steps, or a way to separate content users must compare. Links navigate and expose `aria-current`; filters use filter controls; wizards use a stepper. See the [APG tabs pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/), Carbon's [tab usage](https://carbondesignsystem.com/components/tabs/usage), and NN/g's [Tabs, Used Right](https://www.nngroup.com/articles/tabs-used-right).

Every actual tab strip implements the full APG contract:

- `tablist`, `tab`, and `tabpanel` roles with `aria-selected`, `aria-controls`, and `aria-labelledby` relationships.
- One Tab stop for the selected tab; Left/Right arrows move among tabs, Home/End move to first/last, and Tab proceeds to the panel or next control.
- Automatic activation only for immediately available panels. Remote or expensive panels use arrow-key focus plus Enter and Space activation.
- Selected and focused states are visually distinct and meet contrast requirements. Counts have screen-reader context.
- One nonwrapping row, no nested tabs, and no shrinking or clipping labels to fit. Overflow uses horizontal scrolling with visible controls and automatic scroll-into-view for the focused tab. Fluent's [Tablist guidance](https://fluent2.microsoft.design/components/web/react/core/tablist/usage) also prohibits wrapping.
- Top-level selected state is bookmarkable where the surrounding routing contract supports it, and returning preserves panel state.

## 9. Responsive shell, navigation, and content grids

Responsiveness changes prioritization and layout without removing capability, evidence, or actions. It follows [WCAG 1.4.10 Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) and Fluent's [200% text and 400% zoom accessibility guidance](https://fluent2.microsoft.design/accessibility).

- **Below 900 CSS px**, remove the fixed **216 px** left rail. An explicitly labelled **Open navigation** button opens a labelled navigation drawer with accessible name, current-page state, contained modal focus, Escape/Close, and focus restoration. Selecting a destination closes the drawer and moves focus to the new page's main heading or content. No navigation destination disappears.
- Stack headings, filters, summaries, details, and actions into a logical single-column DOM and focus order. Preserve labels, active filters, identity, and primary actions.
- Replace fixed 62%/38% list-detail splits, fixed side panes, and fixed key/value tracks with measured responsive tracks. Use `minmax(0, 1fr)` where children must shrink, and content-appropriate `repeat(auto-fit, minmax(...))` grids for repeated cards or summaries.
- Prefer **container queries** for components inside windows, drawers, and panels, because available component width is not viewport width. Viewport media queries remain appropriate for shell navigation. Sentry's [frontend source standards](https://raw.githubusercontent.com/getsentry/sentry/master/.agents/skills/design-system/SKILL.md) recommend the same container-based approach.
- Long identifiers wrap or expose an accessible full-value view. Comparison tables, code, and logs may use their own visibly signposted horizontal scroll region; all surrounding content reflows.
- Small-screen record inspection is full width, not a squeezed fixed-width side panel. No export, evidence, recovery, or confirmation action disappears solely because width narrowed.

## 10. Consistency and expert efficiency

AILA uses one canonical behavior for filtering, sorting, pagination, selection, bulk actions, panels, details, disclosures, dialogs, confirmations, empty states, errors, badges, tabs, forms, and wizards. The same verb means the same outcome everywhere. Saved views preserve filters, sort, page size, and columns; expert shortcuts have visible non-shortcut equivalents and never fire while typing in editable fields.

This implements Nielsen's consistency and flexibility heuristics and Shneiderman's consistency and universal-usability rules. Reuse and evolve the existing tokens, `ModulePageProps`, `ConsoleWindow`, `DataPage` contracts, `WizardShell`, widget contracts, and theme registry. Do not introduce a second convention to solve a local problem.

## 11. Explicit non-goals

This constitution does **not** authorize:

1. A new design framework, styling engine, or theme system.
2. Parallel component kits or another generic table, panel, badge, form, query-state, or tabs abstraction.
3. Blanket conversion of comparison tables into cards at any breakpoint.
4. Deletion, reduction, or withholding of technical evidence, exact identifiers, diagnostics, exports, or raw views.
5. Shrinking text, contrast, labels, or targets to make content fit.
6. Raw JSON as a default view, universal ellipsis, hover-only actions, or ARIA added without its required behavior.
7. Changing public page, module, window, wizard, widget, or API contracts merely to obtain visual consistency.

## 12. Dependency-ordered migration map

The inventory baseline is **81 unique runtime registry keys**: 45 config entries plus 53 bespoke entries minus 17 overlaps. At runtime there are **43 config-backed DataPage destinations** (28 plain plus 15 wrappers); the other two config entries are shadowed and are not extra runtime pages. The remaining **38 bespoke-only destinations** complete the 81.

Each slice ships only after its dependencies. The **New runtime pages** column is a non-overlapping coverage ledger, so later family work on an already-counted DataPage or wizard consumer is not counted twice.

| Order | Migration slice and required scope | New runtime pages |
|---|---|---:|
| **0** | **Tokens and chrome first.** Extend the existing global tokens and theme blocks for type, line height, 4 px spacing, content measure, layout tracks, z-index, focus, and responsive behavior. Fix undefined tokens and surface hierarchy. Evolve `ConsoleWindow`, `App`, `LeftRail`, both command palettes, login, settings, notifications, and chat geometry for semantics, focus, keyboard operation, and the below-900 px drawer. Preserve all 12 themes and existing window/module contracts. | 0 |
| **1** | **Canonical shared primitives.** Evolve `RowTable`/`PageColumn`, `DetailPanel`, `FilterBar`, the existing query-state pattern, X-Ray `Panel`, badges, `StructuredValue`, and `CodeBlock`. Add the one missing accessible tabs primitive to this same family. Establish keyboard rows, visible actions, semantic status/severity, stable updates, responsive list/detail, explicit full-value expansion, and distinct async states before page migration. | 0 |
| **2** | **DataPage population.** Migrate the audit's **28 plain generic destinations** first, then its **15 DataPage-backed wrappers**: six VR, two malware, one forensics, and six admin. Migrate `FieldForm`, all 18 create specs, and 17 edit specs here. Resolve stale selected-row snapshots in the shared data spine rather than retaining per-detail workarounds. | **43** |
| **3** | **Admin kit and independent admin pages.** Migrate the audit's nine `admin/kit.tsx` consumers together, then the five independent dashboard, operations-war-room, finding-states, platform-corpus, and persona-routing pages. Replace raw benchmark, integration-schema, lifecycle-diff, and operations payloads through canonical value/detail contracts. Retire duplicate kit behavior after callers move. | **14** |
| **4** | **VR and malware X-Ray.** Migrate the three X-Ray registry destinations together through the shared panel, status strip, layout, theme, turn detail, overlays, and code contracts, including every VR and malware body. Include the bespoke malware health destination. | **4** |
| **5** | **Forensics project.** Migrate the single project destination and all 15 project panels as one family using canonical tabs/navigation, table, detail, query-state, panel, badge, and form contracts. Merge duplicate form controls and retire separate table/panel/badge implementations after migration. | **1** |
| **6** | **Vulnerability and systems.** Migrate shared breadcrumb, palette, and helpers first, then all seven vulnerability sections: scan, findings, CVEs, reports, radar, topology, and visualization. Include the systems registry, system form, and tag-vocabulary flow in the same dependency slice because systems consumes vulnerability helpers and has fixed-track grids. | **8** |
| **7** | **Guided flows.** Improve and retain `WizardShell`, `FieldHelp`, and shared wizard fields. Cover all nine existing consumers: target intake, forensics intake, automation, scheduled report, upload, system, tag vocabulary, vulnerability scan, and onboarding. Migrate custom `NdayProjectForm` onto the same contract. Consolidate automation and scheduled-report typed/key-value editors through existing field contracts. This slice owns the six remaining bespoke-only VR/malware intake and admin onboarding/new-automation/new-scheduled-report destinations and finishes guided-flow behavior embedded in earlier slices. | **6** |
| **8** | **Cost, knowledge, sandbox, and docs.** Migrate these four local-kit families onto shared contracts. Preserve terminal and actual code behavior while replacing generic raw JSON fallbacks and improving prompt, markdown, document, and prose reading modes. | **4** |
| **9** | **Widgets and layout editor.** Preserve `WidgetProps`, catalog entries, and persistence for all seven bodies: bound case, queue depth, budget, recent findings, MCP health, Dante actions, and clock. Replace hard-coded chat/rail geometry, disappearing content, and geometry-key remounts with measured shared layout behavior; migrate the widget-layout destination alongside the host. | **1** |
|  | **Total runtime coverage** | **81** |

### Cross-cutting inventory closure

- Resolve **all eight local tab/button strips** identified by the audit: X-Ray, forensics project, vulnerability, cost, sandbox, notifications, forensics investigation-pane switching, and structured forensics analysis. Use the shared tabs primitive only where the panels are peers. Vulnerability and cost navigation remain links; unread/all notification filtering uses a filter or segmented control rather than acquiring incorrect tab semantics.
- Cover **nine `WizardShell` consumers plus `NdayProjectForm`**, including their Back/Next preservation, review, errors, focus, narrow layouts, and completion states.
- Cover **all seven widgets** in normal, fullscreen-capable, minimized/hidden, resized, narrow, loading, empty, stale, and error states as applicable.
- Apply raw-output review to the audit's structured-output sinks, but do not misclassify intentional JSON exports, network serialization, actual code, terminal output, prompts, or one-time opaque secrets as defects.

## 13. Objective release acceptance gates

A migration slice is complete only when every applicable gate passes with real populated data and keyboard-only operation. Automated accessibility checks supplement, never replace, manual keyboard, zoom, reflow, and screen-reader testing.

1. **Inventory gate:** all 81 runtime destinations, all eight tab/button strips, all ten guided-flow implementations, and all seven widgets are covered. All 71 visible and 10 internal destinations open successfully; no control silently does nothing.
2. **Viewport gate:** test at **320, 768, 1024, and 1440 CSS px**. Also test 1280 px at **400% browser zoom** for the WCAG reflow equivalent. At below 900 px the fixed rail is gone and the labelled drawer works completely.
3. **Zoom and spacing gate:** **200% text resize**, 400% zoom, and WCAG text-spacing overrides cause no clipping, overlap, inaccessible truncation, or loss of function. Narrative and operational roles retain their product minimums.
4. **Overflow gate:** there is **no page-level horizontal overflow** at any required width or zoom. Only intentional, labelled, keyboard-reachable table/code/log regions may scroll horizontally; sticky context and focused content remain visible.
5. **Keyboard gate:** every critical workflow, including filtering, sorting, pagination, selection, expansion, inspection, export, confirmation, cancellation, and any drag alternative, works without a pointer. There are no traps outside intentional modal containment and no positive-`tabindex` repairs.
6. **Focus gate:** every focused component has the visible 2 px product indicator and remains at least partially unobscured as required by WCAG. Opening/closing dialogs, drawers, disclosures, tabs, pagination, deletion, and live updates never loses focus to the body. Dialog focus restoration is verified explicitly.
7. **Target gate:** all pointer targets satisfy WCAG 24 by 24 CSS px minimum or a valid exception. Coarse-pointer checks meet the 44 by 44 CSS px product target in both density modes without shrinking text.
8. **Theme and contrast gate:** spot-check **all 12 themes**, not only the default, for normal text 4.5:1, qualifying large text 3:1, meaningful non-text/focus/state graphics 3:1, surface differentiation, disabled versus active states, and selected/focused distinction. A monochrome review loses no severity, status, selection, or error meaning.
9. **Content stress gate:** populated tables, details, drawers, and tabs include long human titles, full-length IDs and hashes, multiline remediation, empty and null values, large counts, mixed severity/status, long errors, and maximum page size. Nothing is made to fit by reducing type or hiding essential evidence.
10. **Table gate:** every ordinary table has a caption/heading, column and row headers, correct `aria-sort`, visible accessible actions, sticky headers for long content, local overflow where needed, 25-row default, and 10/25/50/100 choices. Screen readers receive correct row/column context.
11. **Tabs gate:** every true tablist passes the complete APG keyboard sequence and relationships. No tab strip wraps or nests, no labels clip, and no navigation link or filter is mislabeled as a tab.
12. **State gate:** first-use, filtered-empty, initial loading, background refresh, initial/partial error, stale, no-access, success, cancellation, and retry states are exercised where applicable. Existing data survives refresh failure, valid input survives submission failure, and partial bulk outcomes identify each record category.
13. **Live-update gate:** incoming data never unexpectedly moves focus, selection, sort, active tab, or reading position. Pause/refresh/freshness behavior and concise assistive-technology announcements are verified.
14. **Raw-content gate:** **zero primary pages, details, wizard reviews, or errors default to raw JSON**, code-only diagnostics, or a stack trace. Structured evidence is complete, and Raw JSON remains an explicit secondary view or export.
15. **Task gate:** representative analysts can identify a record, severity, current state, and next valid action; compare records; inspect evidence; review and perform a consequential action; recover from failure; and resume a saved view without memorizing data from another surface. A five-analyst, five-second identification check is the product usability target, not a WCAG criterion.
