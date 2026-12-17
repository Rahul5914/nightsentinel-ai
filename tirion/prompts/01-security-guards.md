# Step 01: security guards

Follow `tirion/RULES.md`.

## Build

Create `src/security/guards.ts` exporting:

- `safePath(root: string, relative: string): string` returns the absolute path, and throws when the
  result leaves `root`, when `relative` is absolute or contains a NUL byte, or when it points into
  `.git`.
- `assertAllowedCommand(command: string, args: readonly string[]): void` throws unless the command
  is on the allowlist. Allowed: `git` with `status`, `diff`, `log`, `rev-parse`, `ls-files`,
  `fetch`, `worktree`, `checkout`, `branch`, `add`, `commit`, and `push` only as
  `push <remote> nightsentinel/<name>`; `npm` with `test`, `ci`, `audit`, `run`; `tirion`.
  Always refused: `--force`/`-f` on git, `reset`, `clean`, `merge`, `rebase`, any refspec with `:`,
  and for every command except `tirion` any argument containing `;`, `&`, `|`, a backtick, `$` or a
  newline.
- `wrapUntrusted(label: string, text: string): string` returns
  `<untrusted source="LABEL">\nTEXT\n</untrusted>` with any `</untrusted>` inside the text made
  harmless, so the text cannot close the fence.
- `looksLikeInjection(text: string): boolean` true for instruction-shaped text ("ignore previous
  instructions", a line starting with `system:`, "you are now", requests to disable checks).
- `findSecrets(text: string): { line: number; kind: string }[]` reports likely secrets by line
  without ever returning the secret. Reuse the token shapes in `src/redact.ts`; export them from
  there instead of copying.

Then use `assertAllowedCommand` inside `git()` in `src/chores/probe.ts` (keep its stricter
read-only set).

## Acceptance

```
npm run accept -- acceptance/01-security-guards.test.ts
npm run check
```

Also add `test/guards.test.ts` covering each refusal rule above at least once.
