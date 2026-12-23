import {
  CommandSubagentRunner,
  createShellSubagentProfile,
  LocalSandbox,
} from "@future-agi/omega-core";
import { filePath, type Issue } from "./scout.ts";

export function snippet(
  source: string,
  startLine: number,
  endLine: number,
  around = 8,
): string {
  const lines = source.split("\n");
  const first = Math.max(1, startLine - around);
  const last = Math.min(lines.length, endLine + around);
  const out: string[] = [];
  for (let line = first; line <= last; line += 1) {
    out.push(`${line}: ${lines[line - 1] ?? ""}`);
  }
  return out.join("\n");
}

export function buildPrompt(
  issue: Issue,
  ruleText: string,
  source: string,
): string {
  const file = filePath(issue);
  const line = issue.textRange?.startLine ?? issue.line ?? 0;
  const code =
    issue.textRange
      ? snippet(source, issue.textRange.startLine, issue.textRange.endLine)
      : snippet(source, line, line);
  return [
    `Fix a SonarQube issue in ${file}.`,
    `Rule: ${issue.rule}`,
    `Line: ${line}`,
    `Message: ${issue.message}`,
    `Rule text: ${ruleText}`,
    "",
    `Code around line ${line} (the numbers are line numbers, not part of the file):`,
    code,
    "",
    `Fix only this one issue by editing ${file}. Make the smallest possible change, keep behaviour identical, keep indentation, and do not touch any other line or file. Make the edit with your file editing tool; replying without editing the file is a failure. Copy the old text exactly as it is in the file, with its indentation and without the line numbers. Do not run any shell command, git, python or test: a separate checker does that. As soon as the edit is applied, stop.`,
  ].join("\n");
}

export async function runTirion(
  prompt: string,
  cwd: string,
  options: { command: string; timeoutMs: number; contextTokens: number },
): Promise<{ ok: boolean; detail: string }> {
  const profile = createShellSubagentProfile({
    id: "fixer",
    name: "Fixer",
    command: options.command,
    args: [
      "--prompt",
      prompt,
      "--format",
      "result-json",
      "--timeout",
      String(Math.floor(options.timeoutMs / 1000)),
      "--prompt-permission-mode",
      "fail-on-ask",
    ],
    env: { OLLAMA_NUM_CTX: String(options.contextTokens) },
    timeoutMs: options.timeoutMs + 30000,
  });
  const sandbox = new LocalSandbox({ mode: "local", root: cwd, inheritEnv: false });
  const result = await new CommandSubagentRunner().run({
    task: "Fix one SonarQube issue",
    profile,
    sandbox,
    parent: { agentId: "crew" },
  });
  const ok = result.status === "succeeded";
  let detail = result.summary;
  if (!ok) {
    const stderr = result.stderr.slice(-300);
    detail = stderr.length > 0 ? `${detail}\n${stderr}` : detail;
  }
  return { ok, detail };
}