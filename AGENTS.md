# Vans Buddy

老師上課用的桌面語音助理。老師按簡報筆說話，夥伴透過 ACP 交給 Claude Code，再用 agent-desktop 操作 Windows。

Read `GLOSSARY.md` before you name a domain concept. Read `docs/adr/` before you change the architecture.

## Test levels

Run `npm ci` one time in a new worktree. The tests use fakes: no router, no OpenAI, no Chrome, no microphone.

- **Ticket branch**: build, then run only the test files that the ticket changed or added, for example `npm run build && node --test dist/test/call-start.test.js`.
- **Feature branch**: run `npm run typecheck` and `npm test` one time on your machine, before you push for the PR. Write the output of `npm test` to a file in the scratchpad, and read that file.
- **Pull request**: the `Tests` workflow (`.github/workflows/tests.yml`) runs the same two commands on Windows with Node.js 24. It is the last check. It uses no secrets.

## Agent skills

### Issue tracker

Issues and specs live in Jira, in the default project of your `jira init`, used through the `jira` CLI, with the label `vans-buddy`. Code, pull requests, and the issues from before the move stay on GitHub. When you start or finish a ticket, move its status as in **Ticket lifecycle**. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
