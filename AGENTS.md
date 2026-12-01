# Vans Buddy

老師上課用的桌面語音助理。老師按簡報筆說話，夥伴透過 ACP 交給 Claude Code，再用 agent-desktop 操作 Windows。

Read `GLOSSARY.md` before you name a domain concept. Read `docs/adr/` before you change the architecture.

## Agent skills

### Issue tracker

Issues and specs live in the Jira project `SCRUM` (https://mz038197.atlassian.net), used through the `jira` CLI, with the label `vans-buddy`. Code, pull requests, and the issues from before the move stay on GitHub. When you start or finish a ticket, move its status as in **Ticket lifecycle**. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
