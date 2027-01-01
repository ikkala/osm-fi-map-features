# osm-fi-map-features

Map features from OpenStreetMap and Finnish open data, a tile at a time. README.md says what it makes and how to use
it, and the modules themselves how they work: read the ones you need before a change.

## Checks

```sh
npm test            # the unit tests, and the code's copies under .jscpd.json's threshold (jscpd)
npm run typecheck
npm run build       # dist/, which the package's exports point to
npm run mutants     # the changed lines broken on purpose (Stryker): which breaks no test notices
```

Run the mutants once the tests pass, on a change of what the code works out. For a mutant that survives, add the test
that tells it from the code, unless the two do the same: a score is no goal, and nothing fails by it. By default only
the tests nearest to a file run; `-- --all-tests` runs all that reach it.

A cloud session's own Node is older than `package.json` asks for (`engines`), which most checks do not mind. Where one
fails there, run it with the Node asked for (`. /opt/nvm/nvm.sh && nvm install <version>`, seconds) before looking for the
fault in the code.

## Docs

- The README says what the package makes, from which sources, how to use it (options, exports, the tiles' format),
  the licences, and which module does what. How a module works (its rules, thresholds, constants and the places
  that show them) is the module's own, and the history and measurements behind a change are in its commit message.
- A change touches the README only when it adds or removes a module, an option, an export or a source, and then by a
  line or two pointing to the module. `src/readme.test.ts` holds the README to a budget of words: raise it only on
  purpose, not to make room for a change's rules.
- The README restates no constant's value and counts none of the code's own things (modules, options, sources): one
  changed makes it wrong. It names the constant, or says it in words that stay true when it is tuned. `src/docs.test.ts`
  holds it to that as far as a test can, and to naming only constants the code has.
- No new comments but a true why the code cannot tell (how a source errs, why the obvious way is wrong, why a limit is
  what it is), in a line. What a thing is, and its unit (`widthM`, `angleRad`), goes into its name or type. Let the code
  tell a why too where it does so naturally: a condition written out (`process.platform === "win32" && code === "EPERM"`),
  a part taken out into a function of its own, a needless one inlined. A name is true without a comment beside it; it
  never tells a reason, nor is it a sentence, and no function or type is made only to carry a comment's words. The
  exported types and options may tell their unit, order, coordinate system and what a missing value means. A comment
  that tells a reason, a quirk or a contract goes only with what it tells of, not because the code looks evident without it.
  When a change makes an allowed comment untrue, don't reword it: first let names, types and tests tell what it told,
  and take it out of the code and of `allowed-comments.txt`, without asking. What they already tell, as which test
  holds a thing to a rule, needs no comment. Only what the code still cannot tell is proposed to the developer, in its
  new words; and say in the reply which comments went.
  A hook of Claude Code, the commit's hook and a test (`scripts/comments.ts`) let through only the comments of
  `allowed-comments.txt`: propose a new one to the developer at the end of the work, and add it, once approved, with
  `npm run comments -- --allow <file> "<text>"`.
- Rather than copy a stretch of code, share it. `src/duplicates.test.ts` holds the code's copies to `.jscpd.json`'s
  threshold (`npx jscpd --reporters console` lists them): lower it when a change takes copies out, raise it only on
  purpose.
