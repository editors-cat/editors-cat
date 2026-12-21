# Contributing to Editor's Cat

Editor's Cat is made by editors, for editors. Bug reports, fixes, translations and stubborn opinions about
trim behaviour are all welcome.

## Bugs and ideas

- Beta testers: report in GitHub Discussions or Issues. Say what you cut, what you pressed and what the cat did.
- Feature ideas go to the Fund the Cut ballot on editorscat.com. Everyone gets three free votes, and the
  longest lines get built first.

## Code

1. `npm install`, then `npm run dev`.
2. Keep pull requests small and focused, one change each. Run `npm run typecheck` before you push.
3. Don't add network calls, telemetry or accounts. Editor's Cat works offline and stays that way.
4. Sign off every commit (see below).

## Sign-off (DCO)

There's no contributor agreement to sign. Your code comes in under the same licence it goes out under, the
GNU GPL v3, and you keep your copyright. To confirm the code is yours to give, add a sign-off line to each
commit, which is what `git commit -s` does:

```
Signed-off-by: Your Name <you@example.com>
```

It means you agree to the [Developer Certificate of Origin 1.1](https://developercertificate.org/): you wrote
the change, or have the right to submit it under the GPL, and you're fine with it being public, sign-off
included. Use your real name or the name you're known by; anonymous contributions can't be accepted.

## Licence

Editor's Cat is released under the [GNU GPL v3](LICENSE). Third-party notices are in `licenses/`.
