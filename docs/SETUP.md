# Setting up

You need Node 22.3 or newer, git, and for a game Unity 6 (6000.3 or newer) with a licence and the .NET 8 SDK. Agents need a coding tool that is signed in,
Claude Code unless you choose another (docs/AGENT-TOOLS.md).

```
npm run setup                      packages, git hooks, .env from .env.example
npm run bible -- intake            questions about your game; they fill the Game Bible
npm run bible -- interview         the rest of it; then a person signs: npm run bible -- sign --by <name>
npm run new-game my-harbour        a Unity project with rules, tests, recorded games and its land settings
npm run preflight -- --fix         is everything ready
npm run studio -- start            the studio works by itself (docs/RUNNING.md); npm run console shows it
```

One clone is one studio for one game. For another game: `npm run new-studio -- --name "Moss Garden"` makes a clone beside this one.

On Windows PowerShell may refuse `npm run …` because it blocks `npm.ps1`: use `npm.cmd run …`, `.\setup.cmd` or cmd.exe.

`.env` holds your keys and settings and is never committed. `npm run settings` lists every setting (docs/SETTINGS.md); you need none of them to start.
