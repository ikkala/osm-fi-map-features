// npm run comments                             the comments that are not allowed, in the code or (--staged) in the commit
// npm run comments -- --allow <file> "<text>"  allows one, once the developer has approved it
// npm run comments -- --allow                  allows all there are now
// npm run comments -- --prune                  drops from the list those the code no longer has
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ALLOWED_FILE, commentFreeFiles, commentsOf, formatAllowed, isCommentFree, isEntryScript, notAllowed, parseAllowed, readAllowed, type AllowedComments } from "./comments.ts";

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function stagedFiles(root: string): Map<string, string> {
  const names = git(root, "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z").split("\0").filter(isCommentFree);
  return new Map(names.map((name) => [name, git(root, "show", `:${name}`)]));
}

function filesOnDisk(root: string): Map<string, string> {
  return new Map(commentFreeFiles(root).map((name) => [name, readFileSync(path.join(root, name), "utf8")]));
}

function present(root: string): AllowedComments {
  return new Map([...filesOnDisk(root)].map(([file, content]) => [file, new Set(commentsOf(content).map(({ text }) => text))]));
}

function save(root: string, allowed: AllowedComments): void {
  writeFileSync(path.join(root, ALLOWED_FILE), formatAllowed(allowed));
}

function found(files: Map<string, string>, allowed: AllowedComments): string[] {
  return [...files].flatMap(([file, content]) => notAllowed(file, content, allowed).map(({ line, text }) => `${file}:${line}  ${text}`));
}

/** What is wrong, a line each */
export function checkComments(root: string, [mode, file, text]: string[]): string[] {
  if (mode === undefined) {
    return found(filesOnDisk(root), readAllowed(root));
  }
  if (mode === "--staged") {
    return found(stagedFiles(root), parseAllowed(git(root, "show", `:${ALLOWED_FILE}`)));
  }
  if (mode === "--prune") {
    const allowed = new Set([...readAllowed(root).values()].flatMap((texts) => [...texts]));
    save(root, new Map([...present(root)].map(([name, texts]) => [name, texts.intersection(allowed)])));
    return [];
  }
  if (mode === "--allow" && file === undefined) {
    save(root, present(root));
    return [];
  }
  if (mode === "--allow" && file !== undefined && text !== undefined && isCommentFree(file)) {
    const allowed = readAllowed(root);
    save(root, allowed.set(file, (allowed.get(file) ?? new Set()).add(text)));
    return [];
  }
  return [`usage: see the top of ${path.basename(import.meta.filename)}`];
}

if (isEntryScript(import.meta.filename)) {
  const wrong = checkComments(path.resolve(import.meta.dirname, ".."), process.argv.slice(2));
  if (wrong.length > 0) {
    console.error(`Comments not allowed (CLAUDE.md, "Code"):\n${wrong.map((line) => `  ${line}`).join("\n")}`);
    process.exitCode = 1;
  }
}
