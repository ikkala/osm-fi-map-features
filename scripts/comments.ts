import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

export const COMMENT_FREE_DIRS = ["src", "scripts"];
export const ALLOWED_FILE = "allowed-comments.txt";

const DIRECTIVE = /^(?:#!|\/\/\s*@ts-|\/[/*]\s*(?:eslint|c8 ignore|node:coverage))/;
const REGEX_AFTER_WORD = /^(?:return|typeof|case|in|of|delete|void|throw|new|else|do|instanceof|await|yield)$/;

export interface Comment {
  line: number;
  text: string;
}

export type AllowedComments = Map<string, Set<string>>;

export function isCommentFree(file: string): boolean {
  return COMMENT_FREE_DIRS.some((dir) => file.startsWith(`${dir}/`)) && file.endsWith(".ts");
}

export function commentFreeFiles(root: string): string[] {
  const filesIn = (dir: string): string[] =>
    readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        return filesIn(file);
      }
      return isCommentFree(file) ? [file] : [];
    });
  return COMMENT_FREE_DIRS.filter((dir) => existsSync(path.join(root, dir))).flatMap(filesIn).sort();
}

export function isEntryScript(file: string): boolean {
  return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(file);
}

/** TypeScript 7 has no parser to call from JavaScript, so the source is scanned here */
function rawComments(source: string): { start: number; end: number }[] {
  const comments: { start: number; end: number }[] = [];
  const openBracesInTemplates: number[] = [];
  let previous = "";
  let at = 0;
  const skipTo = (end: number) => {
    at = end < 0 ? source.length : end;
  };
  const skipQuoted = (quote: string) => {
    for (at++; at < source.length && source[at] !== quote && source[at] !== "\n"; at++) {
      at += source[at] === "\\" ? 1 : 0;
    }
    at++;
  };
  const skipRegex = () => {
    let inClass = false;
    for (at++; at < source.length && (inClass || source[at] !== "/") && source[at] !== "\n"; at++) {
      if (source[at] === "\\") {
        at++;
      } else if (source[at] === "[") {
        inClass = true;
      } else if (source[at] === "]") {
        inClass = false;
      }
    }
    at++;
  };
  const skipTemplate = () => {
    for (; at < source.length; at++) {
      if (source[at] === "\\") {
        at++;
      } else if (source[at] === "`") {
        at++;
        return;
      } else if (source.startsWith("${", at)) {
        at += 2;
        openBracesInTemplates.push(0);
        return;
      }
    }
  };
  while (at < source.length) {
    const start = at;
    const char = source.charAt(at);
    if (source.startsWith("//", at) || (at === 0 && source.startsWith("#!"))) {
      skipTo(source.indexOf("\n", at));
      comments.push({ start, end: at });
      continue;
    }
    if (source.startsWith("/*", at)) {
      const close = source.indexOf("*/", at + 2);
      skipTo(close < 0 ? -1 : close + 2);
      comments.push({ start, end: at });
      continue;
    }
    if (/\s/.test(char)) {
      at++;
      continue;
    }
    const word = /^[\w$]+/.exec(source.slice(at, at + 200))?.[0];
    const openBraces = openBracesInTemplates.at(-1);
    if (word) {
      at += word.length;
      previous = word;
      continue;
    }
    if (char === '"' || char === "'") {
      skipQuoted(char);
    } else if (char === "`") {
      at++;
      skipTemplate();
    } else if (char === "}" && openBraces === 0) {
      openBracesInTemplates.pop();
      at++;
      skipTemplate();
    } else if (char === "/" && (previous === "" || REGEX_AFTER_WORD.test(previous) || /^[^\w$)\]}"'`]$/.test(previous))) {
      skipRegex();
      previous = ")";
      continue;
    } else {
      if (openBraces !== undefined && (char === "{" || char === "}")) {
        openBracesInTemplates[openBracesInTemplates.length - 1] = openBraces + (char === "{" ? 1 : -1);
      }
      at++;
    }
    previous = char;
  }
  return comments;
}

function textOf(raw: string): string {
  return raw
    .replace(/^\/\*+|\*+\/$/g, "")
    .split("\n")
    .map((line) => line.trim().replace(/^(?:\/\/+|\*(?!\/))/, "").trim())
    .filter((line) => line !== "")
    .join(" ");
}

export function commentsOf(content: string): Comment[] {
  const source = content.replaceAll("\r\n", "\n");
  const lineComments: { start: number; end: number }[] = [];
  for (const raw of rawComments(source)) {
    const last = lineComments.at(-1);
    const goesOn = last && source.startsWith("//", last.start) && source.startsWith("//", raw.start) && /^\n[ \t]*$/.test(source.slice(last.end, raw.start));
    if (goesOn) {
      last.end = raw.end;
    } else {
      lineComments.push({ ...raw });
    }
  }
  return lineComments
    .map(({ start, end }) => ({ line: source.slice(0, start).split("\n").length, raw: source.slice(start, end) }))
    .filter(({ raw }) => !DIRECTIVE.test(raw))
    .map(({ line, raw }) => ({ line, text: textOf(raw) }))
    .filter(({ text }) => text !== "");
}

export function parseAllowed(text: string): AllowedComments {
  const allowed: AllowedComments = new Map();
  let texts = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("  ")) {
      texts.add(line.slice(2));
    } else if (line !== "") {
      texts = new Set();
      allowed.set(line, texts);
    }
  }
  return allowed;
}

export function formatAllowed(allowed: AllowedComments): string {
  return [...allowed]
    .filter(([, texts]) => texts.size > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([file, texts]) => `${file}\n${[...texts].map((text) => `  ${text}\n`).join("")}`)
    .join("\n");
}

export function readAllowed(root: string): AllowedComments {
  return parseAllowed(readFileSync(path.join(root, ALLOWED_FILE), "utf8"));
}

/** A comment allowed in one file is allowed in all, so that code can be moved */
export function notAllowed(file: string, content: string, allowed: AllowedComments): Comment[] {
  const lists = [...allowed.values()];
  return isCommentFree(file) ? commentsOf(content).filter(({ text }) => !lists.some((texts) => texts.has(text))) : [];
}
