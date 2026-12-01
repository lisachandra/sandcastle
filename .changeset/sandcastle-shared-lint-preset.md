---
"@lisachandra/sandcastle": patch
---

chore(sandcastle): adopt the shared lint preset, with a baseline for existing code

`pnpm lint` ran oxlint with no configuration, so it applied oxlint's defaults and none of the rules
the rest of the workspace enforces. This adds `oxlint.config.ts` built from `@isentinel/eslint-config`,
scoped for a Node package rather than a Roblox game (`roblox: false`, `type: "package"`,
`react: true` for the `web/` viewer, `test.vitest`).

Two dependencies came with it. `eslint-plugin-n` is an optional peer the preset needs once the Node
ruleset is active. The override on `@typescript-eslint/utils` is the same one the monorepo carries:
`eslint-plugin-arrow-return-style-x` pins 8.39.0, whose flat-config wrapper reads `FlatESLint` off
`eslint/use-at-your-own-risk` — a name ESLint 10 removed — so the plugin threw at load. 8.65.0 falls
back to `ESLint` and loads.

The source predates the preset, so `sandcastle/baseline` switches off the rules it violates instead
of rewriting 154 files to satisfy them. That is a judgement about scope, not a claim the code is
correct: the same rules stay enabled for new code, and each disabled entry names work that is still
outstanding. Autofixing was tried first and rejected — the `vitest/consistent-test-it` fix rewrote
`test` to `it` without the matching import, leaving 622 type errors.

`assets/**` is ignored because those two scripts ship verbatim in the published tarball, and
`oxfmt/oxfmt` is off because `pnpm lint` already runs the formatter CLI over the same tree.
