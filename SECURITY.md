# Security Policy

We take vulnerabilities in AILA seriously and aim to remediate them before coordinated public disclosure.

## Supported versions

| Release line | Security fixes |
|---|---|
| `0.6.x` | Supported |
| Older release lines | Not supported |

Use the latest `0.6.x` release when evaluating or reporting a defect. Include the exact patch version or commit so maintainers can reproduce the same behavior.

## Report privately

Use the repository's private [GitHub Security Advisory form](https://github.com/project-lambda-zero/AILA/security/advisories/new). This is the preferred private disclosure channel.

Do **not** open a public issue for a suspected vulnerability. Public issue labels do not make an issue private. Do not attach live credentials, access tokens, private evidence, customer data, or an unredacted third-party target to any report.

If GitHub Security Advisories are unavailable to you, contact the repository maintainers through GitHub to request a private channel without including exploit details in public text.

## What to include

Provide enough information for a safe, minimal reproduction:

- Affected AILA version or commit and deployment topology.
- Component, route, module, worker queue, or frontend surface affected.
- Preconditions, required role, and authentication context.
- Numbered reproduction steps using synthetic data where possible.
- Expected and actual security behavior.
- Impact and exploitability assessment, including confidentiality, integrity, availability, or authorization effects.
- Relevant redacted logs or proof of concept, with secrets and private identifiers removed.
- Suggested remediation, if available, and any existing public advisory or CVE.

Do not test a deployment, account, target, or vendor tenant without explicit authorization. Stop testing after demonstrating impact; do not exfiltrate data or perform destructive actions.

## Scope

In scope:

- AILA API, authentication, RBAC, team and tenant isolation, session handling, and frontend shell.
- Platform services, task/workflow execution, MCP integration, secret handling, and audit controls under `src/aila/`.
- Feature modules under `src/aila/modules/`.
- Repository-owned deployment, Compose, launcher, and sandbox configuration.

Report third-party dependency defects to the upstream project as well when applicable. AILA maintainers can track required dependency upgrades or mitigations. General malware behavior in a deliberately analyzed sample, unsafe actions on an unauthorized third-party target, and issues requiring an already-compromised host are not by themselves AILA vulnerabilities.

## Triage and disclosure

We aim to acknowledge reports within 5 business days and complete initial triage within 10 business days. Complex fixes, upstream coordination, or safe validation may require additional time; maintainers will use the private advisory to coordinate status and disclosure.

Please allow remediation and advisory preparation before publishing technical details. A fix may include a release, migration or deployment guidance, and a public advisory. Reporters are credited in the advisory and release notes unless they request otherwise.

## Secure operation

AILA processes untrusted source, binaries, evidence, model output, and tool responses. Deploy it with least-privilege credentials, authenticated private infrastructure, TLS at trust boundaries, current dependencies, protected backups, and restricted worker and MCP network access. Use pentest and vendor operations only within explicit authorization and scope.

Personal ICUHUB vendor secrets are submitted directly from the browser to ICUHUB. Do not route them through logs, issue reports, screenshots, or third-party tooling. See [SECURITY_MODEL.md](docs/SECURITY_MODEL.md), [DATA_PROTECTION.md](docs/DATA_PROTECTION.md), and [DEPLOYMENT.md](docs/DEPLOYMENT.md) for implementation and deployment details.
