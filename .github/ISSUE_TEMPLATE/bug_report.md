---
name: Bug report
about: Report a reproducible defect in AILA
title: ''
labels: bug
assignees: ''
---

# Bug report

> Do not report a suspected security vulnerability here. Use the private channel in [SECURITY.md](../../SECURITY.md). Remove credentials, tokens, private evidence, customer data, and sensitive target details from all attachments.

## What happened

Describe the concrete failure, including any error text that is safe to publish.

## Expected behavior

Describe what should happen instead.

## Reproduction

1.
2.
3.

Include a minimal request, configuration, or synthetic input where useful. State whether reproduction requires live infrastructure or also fails in a focused test.

## Environment

- AILA version or commit:
- OS and version:
- Python version:
- Node.js and pnpm versions, if frontend-related:
- Deployment mode (local, Compose, other):
- Component or module (platform, vulnerability, vr, malware, forensics, pentest, hello_world, frontend):
- Worker queue, if relevant:
- LLM or MCP provider, if relevant, without credentials or private endpoint details:

## Evidence

Attach redacted API, worker, or browser logs and screenshots. Identify whether the behavior was observed with live external systems or mocks.

## Additional context

Add related issues, suspected root cause, and any workaround. Do not include secrets or private target data.
