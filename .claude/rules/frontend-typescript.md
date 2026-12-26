# AILA frontend TypeScript rules

These rules apply to `frontend/`, the single `@aila/shell` application, and shared TypeScript workspace packages.

## Strict TypeScript

`@aila/typescript-config/base` enables `strict`, `isolatedModules`, `noEmit`, and consistent filename casing. Do not weaken those settings in a local tsconfig.

- Do not use `as any`, non-null assertions to silence uncertainty, or chained assertions that discard the actual type.
- Do not add `@ts-ignore`. Use `@ts-expect-error` only for a deliberate compiler limitation or negative test, with an inline explanation.
- Prefer `unknown` for untyped input and narrow it before use. Validate API and integration payloads at the boundary.
- Use `import type` for type-only imports so they are erased and do not introduce runtime cycles.
- Keep return types and component props explicit where they define a shared contract.

Group imports in this order: external packages, workspace packages, `@/` internal imports, then relative imports. The only shell path alias is `@/*`, resolving to `frontend/src/*`. Do not restore retired `@app/*` or `@platform/*` aliases.

## React and console structure

Use function components and hooks. Keep module pages inside the shell and follow the existing window, navigation, and registry contracts:

- Navigation declarations live in `frontend/src/console/nav.ts`.
- Every `<moduleId>:<pageId>` navigation entry needs a renderer in `frontend/src/console/pages/registry.tsx`.
- Declarative table pages use `DataPage` and `pages/configs.ts`.
- Bespoke pages implement `ModulePageProps` from `frontend/src/console/contract.ts`.
- Wizards use the existing wizard registry and shared props.
- Typed API transport lives in `frontend/src/api/`.

Use TanStack Query for remote data, cache invalidation, cancellation, and request identity. Do not replace it with ad hoc fetch-plus-`useEffect` state without a concrete reason. Use local state or the existing Zustand stores for client state; avoid duplicating server state in both.

The shell uses Tailwind 4 and shadcn-based components. Reuse existing primitives, responsive layout patterns, and accessible labels. Preserve keyboard operation, focus management, visible status and error feedback, and readable long values. Do not add Storybook or a second component system unless the project adopts them explicitly.

Navigation uses the History API and query-string deep links through the existing console history code. There is no React Router dependency. Do not import `react-router` or `react-router-dom` without an approved architectural change.

## Dependencies

Every bare import in `frontend/src` must be declared in `frontend/package.json`. Use `dependencies` for runtime imports and `devDependencies` for build, lint, and test-only imports. Reference shared versions through the catalogs in `pnpm-workspace.yaml` rather than introducing a second literal version.

Run `pnpm install` after dependency changes. Do not use npm or yarn in the workspace and do not hand-edit `pnpm-lock.yaml`. Keep Promptfoo dependencies isolated to `tools/promptfoo-runner` rather than adding them to the shell.

## Testing

Vitest uses jsdom and `frontend/src/testSetup.ts`. Test files match `src/**/*.test.ts`, `src/**/*.test.tsx`, or `scripts/**/*.test.mjs`. Use Testing Library queries and `userEvent` for user behavior. The project does not install `@testing-library/jest-dom`; use the matchers and DOM assertions already available in the test setup.

Tests should exercise observable behavior, validation, failure handling, accessibility, and secret clearing. Do not assert implementation-only wiring, incidental copy, or mock echoes as a substitute for behavior. Keep tests deterministic and isolate browser storage, query caches, timers, and global history between cases.

## Verification

Run focused frontend tests while developing, then:

```bash
pnpm -r run type-check
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell test
pnpm --filter @aila/shell run build
```

The production build includes TypeScript checking, Vite output, and the entry-bundle check. Fix stale imports and dead code rather than leaving unused compatibility paths.
