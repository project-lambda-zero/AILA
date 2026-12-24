# Shared agent configuration

`.agents/` is the canonical destination for agent definitions, commands, rules, and skills shared across supported AI coding tools. `scripts/setup_agent_links.py` connects eligible tool-specific directories to this location so shared content has one editable source.

The script is optional. A fresh checkout can contain only this README and tool-local files until setup runs. Project-wide guidance also lives in [AGENTS.md](../AGENTS.md); Claude Code's entry point is [.claude/CLAUDE.md](../.claude/CLAUDE.md).

## Layout

After setup, shared categories are:

```text
.agents/
  agents/     Agent and subagent definitions
  commands/   Slash-command definitions
  rules/      Shared project rules
  skills/     Skill packages
  README.md   This guide
```

`SHARED_CATEGORIES` in `scripts/setup_agent_links.py` defines the linked categories. The default tool directories are `.claude`, `.codex`, `.opencode`, `.cursor`, `.gemini`, and `.aider`.

## Set up links

Run from the repository root:

```bash
python scripts/setup_agent_links.py
```

Useful options:

```bash
python scripts/setup_agent_links.py --dry-run
python scripts/setup_agent_links.py --tools .claude .codex .opencode
python scripts/setup_agent_links.py --categories agents rules
python scripts/setup_agent_links.py --create-missing-tools
```

By default, absent tool directories are skipped. `--create-missing-tools` opts into creating them.

For each requested tool and category, the script:

1. Creates the canonical `.agents/<category>/` directory when needed.
2. Leaves an existing correct link unchanged.
3. Moves entries from a real tool-local directory into the canonical directory, silently deduplicating byte-identical files.
4. Reports divergent files and leaves the directory unlinked instead of overwriting either version.
5. Creates a directory junction on Windows or a symbolic link on POSIX after the directory is ready.

The script only manages the selected category directories. Tool-local files such as `.claude/CLAUDE.md`, `.claude/settings.json`, memory databases, worktrees, and tool configuration are outside its linking scope.

## Author shared content

1. Create or edit the file under `.agents/agents/`, `.agents/commands/`, `.agents/rules/`, or `.agents/skills/`.
2. Preview or run the setup script if the relevant tool is not linked yet.
3. Review the canonical file, not a copied tool-local version.
4. Verify the consuming tool's behavior and commit only the intended source files.

When adding a category, update `SHARED_CATEGORIES` and this guide. Keep harness-specific settings in their tool directory rather than forcing them into shared configuration.

## Version control

`.gitignore` tracks this README and repo-authored `agents`, `commands`, and `rules` content. Bulk external skill installs under `.agents/skills/` remain ignored by default. To ship a specific skill, add an explicit unignore rule for that skill and review its provenance and license before committing it.

Per-tool runtime state remains ignored. Never commit credentials, local memory databases, session state, generated logs, or private investigation data as agent configuration.
