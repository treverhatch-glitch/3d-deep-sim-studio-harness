/**
 * qa/fixtures/e2e-canary/rules.mjs — the plain-code rules of qa/verify-e2e-canary.mjs's game, as `dotnet test` prints them:
 * nine tests pass and one fails, which the game has in quarantine. The train's judge has to say whose red that is.
 */
console.log('  Failed Game.Tests.Wear.Rain [3 ms]\n  Error Message:\n   Expected: 1');
console.log('Failed!  - Failed:     1, Passed:     9, Skipped:     0, Total:    10');
process.exitCode = 1;
