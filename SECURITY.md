# Security

Awesome App Store downloads programs and runs them on people's computers, so
security reports matter more here than in most projects.

## Report privately

Use GitHub's private reporting: the repository's **Security** tab →
**Report a vulnerability**. Please do not open a public issue, discussion or
pull request for a security problem.

Write what you found, how to reproduce it, and which version or commit. You
should get a first answer within 7 days. Once a fix is released, the report is
published as a GitHub security advisory with credit to you, unless you prefer
not to be named.

## What counts

- A catalog recipe that downloads a different file than the one it names, or
  that passes a wrong or missing checksum.
- A way to make the app accept a catalog that is not signed by the project key.
- A sandbox escape: a command-line or web app reading or writing outside its
  own folder and the files the user picked (Linux, bubblewrap).
- A way for an AI agent using the MCP server or `aas do` to run something the
  rules forbid: files outside the AI workspace, an install without the user's
  approval, smuggled options, or an app that is switched off.
- The web mode (`npm run web`) serving anything without its token, or to
  another computer.
- The problem report leaking a token, home path or email.
- A GitHub workflow that exposes a secret to code from a pull request.

## What does not count

- An app in the catalog having its own vulnerability: report it to that app's
  project. If it is serious, also open a normal issue here so we can hold the
  app back.
- Desktop programs running without a sandbox: this is documented (see README,
  "Safety").
- Windows and macOS builds being unsigned: documented in docs/RELEASE.md.

## Supported versions

Only the latest release gets fixes.
