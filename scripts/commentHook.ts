// Claude Code's PreToolUse hook (.claude/settings.json): the tool's call comes as JSON on stdin, the decision goes to stdout.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { field, items, optionalString } from "../src/json.ts";
import { ALLOWED_FILE, isCommentFree, isEntryScript, notAllowed, readAllowed } from "./comments.ts";

export interface Decision {
  permissionDecision: "deny" | "ask";
  permissionDecisionReason: string;
}

const RUNS_ALLOW = /(?:^|[\n;&|(])\s*(?:npm\b[^\n;&|"'`]*\scomments\s+--|node\s[^\n;&|"'`]*checkComments\.ts)\s+--allow\b/;
const WRITES_LIST = /(?:>\s*|\btee\s+(?:-a\s+)?|\bsed\s+-i[^\n;&|]*\s|\b(?:Set-Content|Add-Content|Out-File)\s[^\n;&|]*?)["']?[\w./\\:~-]*allowed-comments\.txt/;

const ALLOWS_ONE = /(?:npm\b[^\n;&|"'`]*\scomments\s+--|node\s[^\n;&|"'`]*checkComments\.ts)\s+--allow\s+([\w./-]+)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/g;
const ONLY_CHANGES_DIRECTORY = /^(?:\s|;|&&|cd\s+(?:"[^"]*"|[^\s;&|"]+))*$/;

function allowing(command: string): Decision {
  const asked = [...command.matchAll(ALLOWS_ONE)].map(([, file = "", quoted, singleQuoted]) => ({ file, text: quoted?.replaceAll('\\"', '"') ?? singleQuoted ?? "" }));
  if (asked.length === 0 || !ONLY_CHANGES_DIRECTORY.test(command.replace(ALLOWS_ONE, ""))) {
    return {
      permissionDecision: "deny",
      permissionDecisionReason: 'The developer is to see what they approve: allow comments in a command that does nothing else, each by its file and text (--allow <file> "<text>"), and say in its description why the code cannot tell it.',
    };
  }
  return {
    permissionDecision: "ask",
    permissionDecisionReason: [
      asked.length === 1 ? "Do you approve this comment in the code?" : `Do you approve these ${asked.length} comments in the code?`,
      ...asked.flatMap(({ file, text }) => ["", `${file}:`, `  ${text}`]),
      "",
      "Yes only adds it to the allowed comments. No: the code goes without it.",
    ].join("\n"),
  };
}

const LIST_CHANGED_BY_HAND: Decision = {
  permissionDecision: "deny",
  permissionDecisionReason: 'The list of allowed comments is changed by its own command alone: npm run comments -- --allow <file> "<text>", which asks the developer, or -- --prune.',
};

function edited(content: string, edit: unknown): string {
  const textAt = (key: string) => (optionalString(field(edit, key)) ?? "").replaceAll("\r\n", "\n");
  const [from, to] = [textAt("old_string"), textAt("new_string")];
  return field(edit, "replace_all") === true ? content.replaceAll(from, () => to) : content.replace(from, () => to);
}

export function decide(call: unknown, root: string): Decision | undefined {
  const input = field(call, "tool_input");
  const command = optionalString(field(input, "command")) ?? "";
  if (WRITES_LIST.test(command)) {
    return LIST_CHANGED_BY_HAND;
  }
  if (RUNS_ALLOW.test(command)) {
    return allowing(command);
  }
  const target = optionalString(field(input, "file_path"));
  if (target === undefined) {
    return undefined;
  }
  const file = path.relative(root, path.resolve(root, target)).replaceAll("\\", "/");
  if (file === ALLOWED_FILE) {
    return LIST_CHANGED_BY_HAND;
  }
  if (!isCommentFree(file)) {
    return undefined;
  }
  const before = existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n") : "";
  const edits = items(field(input, "edits"));
  const after = optionalString(field(input, "content")) ?? (edits.length > 0 ? edits : [input]).reduce<string>(edited, before);
  const allowed = readAllowed(root);
  const known = new Set(notAllowed(file, before, allowed).map(({ text }) => text));
  const added = notAllowed(file, after, allowed).filter(({ text }) => !known.has(text));
  if (added.length === 0) {
    return undefined;
  }
  return {
    permissionDecision: "deny",
    permissionDecisionReason: [
      `No new comments in ${file}:`,
      ...added.map(({ text }) => `  ${text}`),
      "Make the edit without them. Most need nothing in their place; what a thing is, and its unit, goes into its name or type, never a reason into a name.",
      "Where the code cannot tell a true why (an outside service's quirk, why the obvious way is wrong), go on without it and propose the comment to the developer at the end of the work.",
      `Once the developer has approved it: npm run comments -- --allow ${file} "<text>", then add it.`,
    ].join("\n"),
  };
}

if (isEntryScript(import.meta.filename)) {
  const decision = decide(JSON.parse(readFileSync(0, "utf8")), path.resolve(import.meta.dirname, ".."));
  if (decision) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...decision } }));
  }
}
