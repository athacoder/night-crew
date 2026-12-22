import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

export interface Exec {
  code: number;
  stdout: string;
  stderr: string;
}

export type Runner = (
  command: string,
  args: string[],
  cwd: string,
  timeoutMs?: number,
) => Promise<Exec>;

export const run: Runner = (
  command,
  args,
  cwd,
  timeoutMs = 300_000,
): Promise<Exec> =>
  new Promise<Exec>((resolve) => {
    execFile(
      command,
      args,
      { cwd, maxBuffer: 20 * 1024 * 1024, timeout: timeoutMs },
      (error: unknown, stdout: string | undefined, stderr: string | undefined) => {
        const out = typeof stdout === "string" ? stdout : "";
        const err = typeof stderr === "string" ? stderr : "";
        if (!error) {
          resolve({ code: 0, stdout: out, stderr: err });
          return;
        }
        const details = error as {
          killed?: boolean;
          signal?: string;
          code?: number | string;
        };
        if (
          details.killed === true ||
          details.signal === "SIGTERM" ||
          details.code === "ENOENT" ||
          details.code === "EPERM" ||
          details.code === "EACCES"
        ) {
          resolve({ code: 124, stdout: out, stderr: err });
          return;
        }
        const code =
          typeof details.code === "number" ? details.code : 1;
        resolve({ code, stdout: out, stderr: err });
      },
    );
  });

export function branchFor(file: string): string {
  return "night/" + file.replace(/[^a-zA-Z0-9]/g, "-");
}

export async function prepareWorktree(
  repo: string,
  worktree: string,
  file: string,
  base: string,
  exec: Runner = run,
): Promise<void> {
  await exec("git", ["worktree", "remove", "--force", worktree], repo);
  await exec("git", ["worktree", "prune"], repo);
  const branch = branchFor(file);
  let start = base;
  const verify = await exec(
    "git",
    ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
    repo,
  );
  if (verify.code === 0) {
    start = `refs/heads/${branch}`;
  }
  const added = await exec(
    "git",
    ["worktree", "add", "-B", branch, worktree, start],
    repo,
  );
  if (added.code !== 0) {
    throw new Error(added.stderr);
  }
}

export async function isFixed(
  repo: string,
  file: string,
  issueKey: string,
  exec: Runner = run,
): Promise<boolean> {
  const branch = branchFor(file);
  const logged = await exec(
    "git",
    [
      "log",
      `refs/heads/${branch}`,
      "--fixed-strings",
      "--grep",
      issueKey,
      "--format=%H",
    ],
    repo,
  );
  return logged.code === 0 && logged.stdout.trim().length > 0;
}

interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  added: number[];
  removedCount: number;
}

function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  for (const line of diff.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      current = {
        oldStart: Number(header[1]),
        oldCount: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        added: [],
        removedCount: 0,
      };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) {
      current.added.push(current.newStart);
      current.newStart += 1;
    } else if (line.startsWith("-")) {
      current.removedCount += 1;
    }
  }
  return hunks;
}

export async function checkChange(
  worktree: string,
  file: string,
  startLine: number,
  endLine: number,
  python: string,
  exec: Runner = run,
): Promise<void> {
  const status = await exec("git", ["status", "--porcelain"], worktree);
  if (status.stdout.trim().length === 0) {
    throw new Error("no change made");
  }
  for (const row of status.stdout.split("\n")) {
    if (row.length === 0) continue;
    const path = row.slice(3).trim();
    if (path !== file) {
      throw new Error("touched other files");
    }
  }
  const diff = await exec(
    "git",
    ["diff", "--unified=0", "--", file],
    worktree,
  );
  const hunks = parseHunks(diff.stdout);
  for (const hunk of hunks) {
    // Old line range of the hunk; a count of 0 is a pure insertion at
    // oldStart, whose range is the empty range just before oldStart.
    const oldEnd = hunk.oldStart + hunk.oldCount - 1;
    if (oldEnd < startLine - 3 || hunk.oldStart > endLine + 3) {
      throw new Error("changed lines away from the reported line");
    }
  }
  let changedLines = 0;
  for (const line of diff.stdout.split("\n")) {
    if (
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---"))
    ) {
      changedLines += 1;
    }
  }
  if (changedLines > 30) {
    throw new Error("change is too large");
  }
  const tests = await exec(
    python,
    ["-m", "pytest", "-q", "-x", "-p", "no:cacheprovider"],
    worktree,
  );
  if (tests.code !== 0) {
    const tail = tests.stdout.slice(-300);
    throw new Error("tests failed: " + tail);
  }
}

export async function tidy(
  worktree: string,
  file: string,
  exec: Runner = run,
): Promise<void> {
  const diff = await exec(
    "git",
    ["diff", "--unified=0", "--", file],
    worktree,
  );
  const path = `${worktree}/${file}`;
  const content = await readFile(path, "utf8");
  const endsWithNewline = content.endsWith("\n");
  const lines = content.split("\n");
  if (endsWithNewline) lines.pop();
  const removable = new Set<number>();
  let newLine = 0;
  for (const line of diff.stdout.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      newLine = Number(header[1]);
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) {
      if (line.slice(1).trim().length === 0) {
        removable.add(newLine);
      }
      newLine += 1;
    }
  }
  for (const lineNumber of [...removable].sort((a, b) => b - a)) {
    lines.splice(lineNumber - 1, 1);
  }
  const next = lines.join("\n");
  await writeFile(path, endsWithNewline ? next + "\n" : next, "utf8");
}

export async function commit(
  worktree: string,
  file: string,
  message: string,
  exec: Runner = run,
): Promise<void> {
  const added = await exec("git", ["add", file], worktree);
  if (added.code !== 0) {
    throw new Error(added.stderr);
  }
  const committed = await exec("git", ["commit", "-m", message], worktree);
  if (committed.code !== 0) {
    throw new Error(committed.stderr);
  }
}