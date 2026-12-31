# `.cursor`: agent context for this repository

Not deployed with the API. Start with [AGENTS.md](../AGENTS.md). Every document is listed in [docs/index.md](../docs/index.md).

| Folder | What it holds |
| --- | --- |
| `rules/` | Rules that load by file path (`globs`). [Documentation maintenance](rules/documentation-maintenance.mdc) says where each kind of fact belongs |
| `agents/` | [docs-keeper](agents/docs-keeper.md): fixes the document that owns a fact after a change |
| `skills/` | [hit-vantage-api](../.agents/skills/hit-vantage-api/SKILL.md) calls this server's API. [ringcentral-api](skills/ringcentral-api/SKILL.md) covers the RingCentral API |
| `scripts/`, `environment.json`, `Dockerfile` | The Cursor Cloud environment |
