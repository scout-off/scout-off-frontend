# Mutation testing

Stryker (`stryker.config.json`) mutates `lib/contract.ts` and `lib/sanitize.ts`
and runs the focused Jest suites in `__tests__/lib/contract.test.ts` and
`__tests__/lib/sanitize.test.ts`.

```bash
npm run test:mutation
```

The HTML report is written to `reports/mutation/index.html` (gitignored). The
same command runs in the manually dispatched `Mutation Testing` workflow
(`.github/workflows/mutation-testing.yml`); it is not part of PR CI because a
full run takes roughly 15–20 minutes.

## Accepted surviving mutants

These are deliberate gaps or defensive/unreachable code, not missing tests:

- `lib/contract.ts` `captureContractError` (lines 102–108): unused helper; it is
  never called from any production or test path.
- `lib/contract.ts` `assertSourceMatchesSigner` (lines 273–276) and its call in
  `buildTx` (line 289): defensive source === signer invariant. Every public
  builder passes the same key for both arguments, so a mismatch cannot be
  triggered through the exported API.
- `lib/contract.ts` fallback message in `assertContractCompatible` (line 262):
  unreachable defensive `??` fallback; incompatible results always carry a
  message.
- `lib/sanitize.ts` empty-input guard (line 4): equivalent mutant — DOMPurify
  also returns `''` for empty/null input.
- `lib/sanitize.ts` `ALLOWED_TAGS: []` (line 12): Stryker's string-array
  replacement (`["Stryker was here"]`) only differs for an input tag with that
  exact literal name; real HTML tags are still stripped in both cases.
