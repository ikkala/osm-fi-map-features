import { readdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";

const TYPESCRIPT = "any|unknown|never|string|number|boolean|object|symbol|bigint|of|as|is";
const QUOTED_OR_COMMENT = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[^]|[^`\\])*`|\/\*[^]*?\*\/|\/\/[^\n]*/g;

export interface TypeName {
  line: number;
  name: string;
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");

function found(code: string, patterns: RegExp[]): TypeName[] {
  const starts = new Map(patterns.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => [match.index + match[0].length, match[0]])));
  return [...starts]
    .sort(([a], [b]) => a - b)
    .map(([end, text]) => ({ line: code.slice(0, end).split("\n").length, name: /\w+$/.exec(text)?.[0] ?? "" }));
}

export function typeNamesInTypeScript(source: string): TypeName[] {
  const code = stripTypeScriptTypes(source).replace(QUOTED_OR_COMMENT, blank);
  return found(code, [
    new RegExp(`\\b(?:const|let|var|function|class)\\s+(?:${TYPESCRIPT})\\b`, "g"),
    new RegExp(`(?:[({[,]|\\.\\.\\.|\\w\\s*:)\\s*(?:${TYPESCRIPT})(?=\\s*(?:=(?!=)|,|\\)\\s*(?:=>|\\{)|[\\]}][^;\\n]*(?:=|\\bof\\b)))`, "g"),
    new RegExp(`(?<![.\\w$])(?:${TYPESCRIPT})(?=\\s*=>)`, "g"),
  ]);
}

export function filesUnder(root: string, dirs: string[], extension: string): string[] {
  return dirs.flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(extension))
      .map((file) => `${dir}/${file.replaceAll(path.sep, "/")}`),
  );
}
