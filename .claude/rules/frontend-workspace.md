# AILA frontend workspace rules

The JavaScript workspace is rooted at the repository and managed only by pnpm. It contains one runtime frontend application, `@aila/shell`, plus shared tooling. Module UI does not have its own package, build, or frontend manifest.

## Current packages

| Package | Path | Role |
|---|---|---|
| `@aila/shell` | `frontend/` | React 19 SPA, all module pages and wizards, API client, and frontend tests |
| `@aila/typescript-config` | `packages/typescript-config/` | Shared `base`, `react-vite`, and `react-module` tsconfigs |
| `@aila/oxlint-config` | `tools/oxlint/` | oxlint anti-slop plugin and rules |
| `@aila/promptfoo-runner` | `tools/promptfoo-runner/` | Isolated Promptfoo evaluation dependencies |

Root manifests require Node.js 22.22.0+ and pnpm 10.30.0+. `packageManager` selects the pnpm release through Corepack.

## Dependency ownership

1. `@aila/shell` owns every runtime dependency imported by `frontend/src`. Declare runtime imports in `dependencies` and build, lint, or test tools in `devDependencies`.
2. Do not create `src/aila/modules/<module>/frontend/package.json` or add `@aila/<module>-frontend` workspace packages. That layout was removed.
3. Do not add a dependency to the shell for an unrelated tool. Promptfoo remains in `@aila/promptfoo-runner`.
4. Shared versions use the default catalog or a named catalog in `pnpm-workspace.yaml`. Reference them as `catalog:` or `catalog:<name>` instead of adding competing literal versions.
5. Workspace-internal dependencies use `workspace:*` where required.
6. Run `pnpm install` after dependency changes. Never hand-edit `pnpm-lock.yaml`, and do not mix npm or yarn lockfiles into the workspace.

Examples:

```bash
corepack enable
pnpm install
pnpm add <package> --filter @aila/shell
pnpm add -D <test-package> --filter @aila/shell
pnpm --filter @aila/shell exec <command>
```

When a newly shared dependency has no suitable catalog, add its catalog entry once and reference it from each consumer. Regenerate the lockfile with pnpm and review the resulting resolution.

## Add or change a module page

1. Add the module or page to `MODULES` in `frontend/src/console/nav.ts`.
2. Add the corresponding `<moduleId>:<pageId>` entry to `PAGE_REGISTRY` through `frontend/src/console/pages/registry.tsx`.
3. For a standard data page, add a `PAGE_CONFIGS` entry in `frontend/src/console/pages/configs.ts`. For a bespoke surface, lazy-load a component that accepts `ModulePageProps` from `frontend/src/console/contract.ts`.
4. Add typed transport and query hooks under `frontend/src/api/` using the existing API client.
5. Add or update any wizard through the console wizard registry rather than creating a parallel navigation path.
6. Test deep links, row or entity handoff, loading and error states, authorization behavior, keyboard operation, and narrow layouts as applicable.

A navigation item without a registry entry does not open a usable page. Keep navigation ids, page configs, lazy imports, and backend endpoint contracts synchronized.

## Styling and application conventions

- Use the existing Tailwind 4 and shadcn-based primitives. The old plain-CSS-only rule no longer applies.
- Use `@/*` for shell imports. Module-local frontend code is simply shell code and should not climb through relative paths into another module's surface.
- Use TanStack Query for server state and the existing client for bearer renewal, CSRF/session behavior, and team-scope headers.
- Use the console's History API and query-string helpers for deep links. Do not introduce React Router packages.
- Follow the existing assistant-ui chat shell and shared page/window primitives instead of building duplicate module-specific shells.

## Verification

After relevant changes, run focused tests and then:

```bash
pnpm -r run type-check
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell test
pnpm --filter @aila/shell run build
```

`pnpm dev` starts the SPA on port `3000`; `pnpm build` builds the same application for production. `pnpm preview` serves the production build on port `4173`. The build also runs the entry-bundle size check.
