# Contributing to Club Agents

Thanks for wanting to help. Bug reports, agent compatibility notes, art, docs and code are all
welcome.

## Before you start

- **Bugs**: open an issue with what you did, what you expected and what happened. Include
  `club-agents doctor` output, your OS and Node version, the agent you used, and the relevant
  lines of `~/.club-agents/hub.log` (check them for project paths or prompts you would rather not
  share).
- **Security issues**: do not open an issue. See [SECURITY.md](SECURITY.md).
- **Features and larger changes**: open an issue first so we can agree on the approach before you
  spend time on it. [docs/ROADMAP.md](docs/ROADMAP.md) lists what is planned and
  [docs/adr](docs/adr) records past decisions.

## Setup

Node >= 22.16 and pnpm >= 12 (`corepack enable` picks the pinned version).

```sh
pnpm install
pnpm exec playwright install chromium   # once, for e2e
pnpm build
pnpm dev                                # hub on :4400 + Vite on :5173
```

[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) covers the dev loop, the scripted test agent, e2e and
contract tests, and how to add an agent kind or a zone.

## Making a change

1. Branch from `main`.
2. Keep the change focused: one fix or feature per pull request.
3. Add or update tests next to the code (`*.test.ts(x)`). Behaviour users can see in the world or
   the panels should be covered by a Playwright spec in `packages/web/e2e`.
4. Run the same checks as CI before you push:

   ```sh
   pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm e2e
   ```

5. For UI changes, add a screenshot or short recording to the pull request.

### Conventions

- TypeScript strict ESM, named exports, no `any`, no non-null assertions without a comment.
- zod at every boundary: config, scripts, registry data, WebSocket frames.
- Package boundaries are enforced (`dependency-cruiser`, `eslint-plugin-boundaries`); if a rule
  blocks you, the dependency usually belongs somewhere else.
- Protocol changes (`packages/protocol`) need an upcast for stored events and an updated golden
  fixture; see [ADR 0003](docs/adr/0003-event-sourced-ws-protocol.md).
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org)
  (`feat(web): …`, `fix(hub): …`, `docs: …`) and explain why, not only what.

### Art

All art is original and drawn in code (Pixi Graphics, SVG). Do not contribute Club Penguin or
other third-party assets, fonts or logos, or close copies of them.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
