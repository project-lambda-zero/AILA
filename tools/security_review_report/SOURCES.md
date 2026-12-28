# Security review reporting sources

## Reporting and remediation guidance

- [NIST SP 800-115, sections 8.1–8.3](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-115.pdf): tailor reporting to management and technical readers, address root cause for each finding, include methodology/results/analysis and a POA&M, and verify remediation through audit or retesting.
- [OWASP WSTG Reporting Structure](https://wstg.owasp.org/latest/18-Reporting/01-Reporting_Structure/): record scope, limitations, timeline, objectives, stable finding IDs, descriptions, remediation, and resources; clean tool output rather than reproducing raw logs.
- [Microsoft Web App Pen Test Agent, “Review the results”](https://learn.microsoft.com/en-us/security/agentic-security/web-app-pen-test-agent): review scope and completion, evidence, contextual impact, remediation, then follow-up. A severity or validation label alone is not proof.
- [Microsoft MSRC report-quality guidance](https://www.microsoft.com/en-us/msrc/blog/2018/11/should-you-send-your-pen-test-report-to-the-msrc): actionable reports connect a specific attack vector or demonstration to the actual environment and its mitigations.
- [CISA Risk and Vulnerability Assessment fact sheet](https://www.cisa.gov/sites/default/files/publications/VM_Assessments_Fact_Sheet_RVA_508C.pdf): provide actionable, prioritized remediation and follow-up after the final report.
- [CISA FY2023 RVA analysis](https://www.cisa.gov/sites/default/files/2024-09/FY23_RVA_Analysis_508.pdf): pair findings and mitigations with technical attack-path detail where supported.
- [Google AI VRP report-quality rules](https://bughunters.google.com/about/rules/google-friends/ai-vulnerability-reward-program-rules): description, preconditions, product-specific impact, reproduction, and concise evidence are quality dimensions. These criteria are program-specific, not a universal scoring system.

## Empirical boundaries

- [RELAY, arXiv:2612.09971](https://arxiv.org/abs/2612.09971): 30 memory-safety cases; source-only auditor reports did not establish remediation lift, and 15 stored reports described a different flaw from the exploit trigger. Evaluate whether a report transmits the correct flaw and evidence, not whether it sounds polished.
- [Security issue reports on GitHub, arXiv:2112.10359](https://arxiv.org/abs/2112.10359): 14.7% of 333 manually reviewed reports contained reproducibility data and 2 contained a concrete fix. Resolution-time results are correlational; no evidence showed that merely including a fix shortened resolution.
- [Maintainer review of bug-bounty reports, arXiv:2409.07670](https://arxiv.org/abs/2409.07670): surveys and interviews identify thoroughness, accurate severity, reproduction, and controlled disclosure as practical concerns; the samples are not generalizable to every maintainer population.
- [LLM-generated DevSecOps reports, arXiv:2410.01899](https://arxiv.org/abs/2410.01899): a 23-participant exploratory study observed hallucinated financial-impact figures and unrealistic recommendations. Generated impact and remediation require evidence review.

**Visual-style evidence boundary:** none of these sources establishes a universally superior palette, typography, chart type, or dark/light presentation. The `#131314` background, restrained typography, and purple/orange accents are Lambda Zero brand choices, not claims of statistical superiority.

## Reusable GitHub skill patterns

- [OpenAI codex-security vulnerability-writeup](https://github.com/openai/codex-security/blob/main/plugins/codex-security/skills/vulnerability-writeup/SKILL.md) and [report format](https://github.com/openai/codex-security/blob/main/plugins/codex-security/skills/vulnerability-writeup/references/report-format.md): distinguish supplied evidence, inspected source, observed execution, and inference; verify affected and fixed releases.
- [GitHub awesome-copilot security-review](https://github.com/github/awesome-copilot/blob/main/skills/security-review/SKILL.md): scope resolution, verification, coverage disclosure, and explicit static-analysis limitations.
- [AMD gaia security-assessment](https://github.com/amd/gaia/blob/main/.claude/skills/security-assessment/SKILL.md): map root cause to consequence and review gates and bypass paths; project-specific scoring decisions are not reusable evidence.
- [mn-youssef/security-skills pentest-reporting](https://github.com/mn-youssef/security-skills/blob/master/skills/pentest-reporting/SKILL.md): two-audience structure, dated finding status, and retest using the original reproduction path. This is community guidance rather than a standard.

The renderer uses ReportLab and pypdf already pinned by the repository. It adds no runtime dependency and copies no large third-party text.
