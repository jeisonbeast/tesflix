# Contributing to TesFlix

## Before you write code

1. Open an issue for anything bigger than a fix. A new service uses the "New service" form.
2. Read [`docs/principles.md`](docs/principles.md).
3. Adding a service? Follow [`docs/adding-a-service.md`](docs/adding-a-service.md).

## Making the change

```bash
npm ci
npm test            # must pass (the image build runs it again on its own Node: check that build after a push)
npm run licences    # must pass if you added a dependency
npm run names       # part of npm test: the old name is left only where ALLOW says why
```

`npm run names` fails where the project's old name appears, unless `tools/name-check.mjs` lists that place with a reason. Write TesFlix.

- One change per pull request.
- Code that reads a service's answers comes with tests. Tests never call a real service.
- Plain JavaScript modules, no build step, no framework.
- A new container setting also goes in `docs/development.md` and `docs/settings.md`.

## Whose code it is

- **Licence.** Your contribution is under the project's licence (`LICENSE`). You keep your copyright; there is nothing to sign.
- **Copied or adapted code** keeps its copyright notice and gets a line in [`THIRD-PARTY.md`](THIRD-PARTY.md).
- **A new dependency** must be under a licence on the accepted list (`tools/licence-check.mjs`).
- **Never** contribute code from a leaked, decompiled or closed-source program.
- **Learned from an open-source project?** Name it and its licence in your file's opening comment.
- **Logos** are used only to mark the service they belong to.

## What doesn't fit

- A password sign-in where the service offers a QR code or a device sign-in. Where a password is the only way, the person types it on their own phone and it goes only to that service.
- One shared account for a whole server. Every person signs in to every service as themselves.
- Keys, tokens, account names, real server addresses or personal details, anywhere.
- A change that needs a browser setting flipped.

## The pull request

Every change comes as a pull request to the `dev` branch. Releases reach `main` from there.

- **You tested it.** Fill in the template: what you ran, with what kind of account, and what you didn't run.
- **We review that the code is sound and fits the project.** We take your word that it works.
- **A new service arrives working and listed.** People see it as soon as it is merged; its setting at `0` turns it off.
- One approval merges it, once the build is green. The build runs the tests and checks dependencies and licences.

Security problems: see [`SECURITY.md`](SECURITY.md), not an issue.
