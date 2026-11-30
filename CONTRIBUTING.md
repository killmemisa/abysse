# Contributing

Issues and pull requests are welcome in Russian or English.

## Reporting a problem

Use the issue templates: «Ошибка / Bug report» or «Предложение / Feature request». Never paste
a subscription link, HWID, server address or key: they are private. Remove them from logs too.

Security problems are reported privately, as described in [SECURITY.md](SECURITY.md), not in
issues.

## Changing the code

[ABYSSE.md](ABYSSE.md) explains how to prepare and build Abysse. The rules for changes are in
[AGENTS.md](AGENTS.md); in short:

- one topic per pull request, with the problem and the approach in your own words;
- code, comments and commit messages in English, commit subjects in Conventional Commits
  (`fix(sysproxy): …`);
- minimal diffs that match the surrounding code;
- one line in `Changelog.md` per user-visible change, describing what the user sees.

Before committing, run the checks of the part you changed:

```sh
cargo clippy --all-targets --all-features -- -D warnings
cargo fmt
pnpm typecheck
pnpm lint
pnpm format
pnpm test
```

## Translations

Russian, English and Chinese (Simplified and Traditional) are maintained. See
[docs/CONTRIBUTING_i18n.md](docs/CONTRIBUTING_i18n.md) for the locale files and their tools.

## License

Abysse is licensed under [GPL-3.0-only](LICENSE). By contributing you agree that your
contribution is distributed under the same license.
