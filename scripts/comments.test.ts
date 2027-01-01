import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { checkComments } from "./checkComments.ts";
import { decide } from "./commentHook.ts";
import { commentFreeFiles, commentsOf, formatAllowed, isCommentFree, notAllowed, parseAllowed, readAllowed } from "./comments.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const FILE = "src/a.ts";
const ALLOWED_FILE = "allowed-comments.txt";

const texts = (source: string) => commentsOf(source).map(({ text }) => text);

test("the code has no comments but the allowed ones (npm run comments)", { skip: "STRYKER_NAMESPACE" in process.env }, () => {
  const allowed = readAllowed(ROOT);
  const files = commentFreeFiles(ROOT);
  assert.ok(files.length > 100);
  const found = files.flatMap((file) => notAllowed(file, readFileSync(path.join(ROOT, file), "utf8"), allowed).map(({ line, text }) => `${file}:${line}  ${text}`));
  assert.deepEqual(found, []);
});

test("comments are found by their text, whatever their marks and line breaks", () => {
  assert.deepEqual(commentsOf("const a = 1; // one\r\n\r\n/**\r\n * two\r\n * lines\r\n */\r\nconst b = 2;"), [{ line: 1, text: "one" }, { line: 3, text: "two lines" }]);
  assert.deepEqual(texts("  // one\n  // comment\n\n  // another\n"), ["one comment", "another"]);
  assert.deepEqual(texts("a(); // beside\n// below"), ["beside below"]);
});

test("what only looks like a comment is none", () => {
  assert.deepEqual(texts('const url = "https://a"; const b = \'/* b */\';'), []);
  assert.deepEqual(texts("const c = `// ${x ? `// ${{ a: 1 }.a}` : \"}\"} // c`; // real"), ["real"]);
  assert.deepEqual(texts("const r = /[/*]\\/\\//.test(s); const d = a / b; // real"), ["real"]);
  assert.deepEqual(texts("return /\\/\\//;"), []);
});

test("directives are let be, and files that are not the code's", () => {
  assert.deepEqual(texts("#!/usr/bin/env node\n// @ts-expect-error wrong on purpose\n/* c8 ignore next */\na();"), []);
  assert.equal(isCommentFree("node_modules/a/index.ts"), false);
  assert.equal(isCommentFree("dist/index.d.ts"), false);
  assert.equal(isCommentFree(FILE), true);
});

test("the list of allowed comments reads back as written, by file", () => {
  const allowed = new Map([["b.ts", new Set(["one", "two"])], ["a.ts", new Set(["three"])], ["empty.ts", new Set<string>()]]);
  assert.equal(formatAllowed(allowed), "a.ts\n  three\n\nb.ts\n  one\n  two\n");
  assert.deepEqual(parseAllowed(formatAllowed(allowed)), new Map([["a.ts", new Set(["three"])], ["b.ts", new Set(["one", "two"])]]));
});

function repository(t: TestContext): string {
  const root = mkdtempSync(path.join(tmpdir(), "comments-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, FILE), "// known\r\nconst a = 1;\r\nconst b = 1;\r\n");
  writeFileSync(path.join(root, ALLOWED_FILE), `${FILE}\n  approved\n`);
  return root;
}

test("an edit that adds a comment is denied, and one that keeps, drops or adds an approved one is not", (t) => {
  const root = repository(t);
  const edit = (old_string: string, new_string: string) => decide({ tool_name: "Edit", tool_input: { file_path: path.join(root, FILE), old_string, new_string } }, root);
  const denied = edit("const a = 1;\nconst b", "const a = 1; // new\nconst b");
  assert.equal(denied?.permissionDecision, "deny");
  assert.match(denied?.permissionDecisionReason ?? "", /\n {2}new\n/);
  assert.equal(edit("const a = 1;", "const a = 2;"), undefined);
  assert.equal(edit("// known\n", ""), undefined);
  assert.equal(edit("const b", "// approved\nconst b"), undefined);
  assert.equal(edit("// known", "// known, and more")?.permissionDecision, "deny");
});

test("a file written whole and several edits at once are looked at too, other files are not", (t) => {
  const root = repository(t);
  const write = (file: string, content: string) => decide({ tool_name: "Write", tool_input: { file_path: path.join(root, file), content } }, root)?.permissionDecision;
  assert.equal(write("src/new.ts", "// new\n"), "deny");
  assert.equal(write("src/new.ts", "// approved\n"), undefined);
  assert.equal(write("dist/new.ts", "// new\n"), undefined);
  const edits = [{ old_string: "a = 1", new_string: "a = 2" }, { old_string: "= 1;", new_string: "= 1; // new", replace_all: true }];
  assert.equal(decide({ tool_name: "MultiEdit", tool_input: { file_path: path.join(root, FILE), edits } }, root)?.permissionDecision, "deny");
});

test("the command finds the comments not allowed, on disk or in the commit, allows them and prunes the list", (t) => {
  const root = repository(t);
  const run = (...args: string[]) => checkComments(root, args);
  const list = () => readFileSync(path.join(root, ALLOWED_FILE), "utf8");
  assert.deepEqual(run(), [`${FILE}:1  known`]);
  for (const args of [["init", "-q"], ["add", ALLOWED_FILE]]) {
    execFileSync("git", args, { cwd: root, stdio: "ignore" });
  }
  assert.deepEqual(run("--staged"), []);
  execFileSync("git", ["add", FILE], { cwd: root, stdio: "ignore" });
  assert.deepEqual(run("--staged"), [`${FILE}:1  known`]);
  assert.deepEqual(run("--allow", FILE, "known"), []);
  assert.equal(list(), `${FILE}\n  approved\n  known\n`);
  assert.deepEqual(run(), []);
  assert.deepEqual(run("--prune"), []);
  assert.equal(list(), `${FILE}\n  known\n`);
  writeFileSync(path.join(root, FILE), "// other\n");
  assert.deepEqual(run("--allow"), []);
  assert.equal(list(), `${FILE}\n  other\n`);
  assert.equal(run("--allow", "README.md", "text").length, 1);
});

test("allowing comments asks the developer, showing each with its file, and only in a command that does nothing else", (t) => {
  const root = repository(t);
  const run = (command: string) => decide({ tool_name: "Bash", tool_input: { command } }, root);
  const allow = (text: string) => `npm run comments -- --allow ${FILE} ${text}`;
  const one = run(`cd "a dir" && ${allow('"why \\"so\\" it is"')}`);
  assert.equal(one?.permissionDecision, "ask");
  assert.ok(one.permissionDecisionReason.startsWith(`Do you approve this comment in the code?\n\n${FILE}:\n  why "so" it is\n`), one.permissionDecisionReason);
  const two = run(`${allow('"first"')}; ${allow("'second'")}`);
  assert.equal(two?.permissionDecision, "ask");
  assert.match(two.permissionDecisionReason, /these 2 comments[^]*first[^]*second/);

  for (const command of [`${allow('"why"')}; git status`, `npm test && ${allow('"why"')}`, allow(""), "node scripts/checkComments.ts --allow", "cd . && npm run -s comments -- --allow"]) {
    assert.equal(run(command)?.permissionDecision, "deny", command);
  }
  for (const command of [`echo "  why" >> ${ALLOWED_FILE}`, `Set-Content -Path ${ALLOWED_FILE} -Value "why"`]) {
    assert.equal(run(command)?.permissionDecision, "deny", command);
  }
  for (const command of ["npm run comments", "npm run comments -- --prune", `git add ${ALLOWED_FILE}`]) {
    assert.equal(run(command), undefined, command);
  }
});

test("a command that only speaks of allowing, or reads the list, does not ask", (t) => {
  const root = repository(t);
  const run = (command: string) => decide({ tool_name: "Bash", tool_input: { command } }, root)?.permissionDecision;
  assert.equal(run(`grep -rn "comments -- --allow" CLAUDE.md`), undefined);
  assert.equal(run(`echo '{"command":"npm run comments -- --allow"}' | node scripts/commentHook.ts`), undefined);
  assert.equal(run(`npm test > out.txt; git add out.txt ${ALLOWED_FILE}`), undefined);
  assert.equal(run(`grep -c why 2>&1 ${ALLOWED_FILE}`), undefined);
  assert.equal(run("node -e 'const file = () => `${dir}/allowed-comments.txt`'"), undefined);
});

test("the list of allowed comments is not edited by hand", (t) => {
  const root = repository(t);
  assert.equal(decide({ tool_name: "Edit", tool_input: { file_path: path.join(root, ALLOWED_FILE), old_string: "a", new_string: "b" } }, root)?.permissionDecision, "deny");
});
