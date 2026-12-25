# Pull request

## Summary

Describe the problem and the observable change. Keep the scope focused.

## Implementation

Explain the approach, affected components, and important design decisions. Link architecture or module documentation where useful.

## Verification

List the exact checks you ran and their results. Include focused behavioral tests before broader gates.

```text
Commands and results:
```

### Quality gates

Run every applicable gate from [CONTRIBUTING.md](../CONTRIBUTING.md):

- [ ] `make check`
- [ ] `make test`
- [ ] `make security-scan` when dependencies or security-sensitive code changed
- [ ] `pnpm --filter @aila/shell run lint` for frontend changes
- [ ] `pnpm --filter @aila/shell test` for frontend changes
- [ ] `pnpm --filter @aila/shell run build` for frontend changes
- [ ] Additional live or integration checks are identified separately from mocked tests

Explain any gate not run. Do not claim live infrastructure, browser, SMTP, IdP, vendor, VM, or MCP coverage unless it was actually exercised.

## Impact

- [ ] Database schema is unchanged, or the Alembic migration and upgrade/fresh-database verification are included
- [ ] API, task, workflow, and frontend contracts remain synchronized
- [ ] Worker queue and deployment inventories are updated when execution tracks changed
- [ ] User or operator documentation and relative links are updated
- [ ] Security, privacy, authorization, accessibility, and secret-handling impact has been considered
- [ ] Screenshots or recordings are included for visual changes, with sensitive data removed

## Related issues

Closes #

## Notes for reviewers

Call out deployment steps, remaining limitations, or areas needing focused review. Do not include secrets or private target data.
