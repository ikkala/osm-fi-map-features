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

function edited(content: string, edit: unknown): string {
  const textAt = (key: string) => (optionalString(field(edit, key)) ?? "").replaceAll("\r\n", "\n");
  const [from, to] = [textAt("old_string"), textAt("new_string")];
  return field(edit, "replace_all") === true ? content.replaceAll(from, () => to) : content.replace(from, () => to);
}

export function decide(call: unknown, root: string): Decision | undefined {
  const input = field(call, "tool_input");
  const command = optionalString(field(input, "command")) ?? "";
  if (RUNS_ALLOW.test(command) || WRITES_LIST.test(command)) {
    return { permissionDecision: "ask", permissionDecisionReason: "This allows comments in the code: only the developer approves them" };
  }
  const target = optionalString(field(input, "file_path"));
  if (target === undefined) {
    return undefined;
  }
  const file = path.relative(root, path.resolve(root, target)).replaceAll("\\", "/");
  if (file === ALLOWED_FILE) {
    return { permissionDecision: "ask", permissionDecisionReason: "This changes the list of allowed comments: only the developer approves them" };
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
