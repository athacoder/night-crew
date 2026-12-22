import fs from "node:fs";
import nodePath from "node:path";

export type Outcome = "kept" | "rejected";

export interface Result {
  issueKey: string;
  rule: string;
  file: string;
  line: number;
  message: string;
  outcome: Outcome;
  reason: string;
  stage: string;
  seconds: number;
  prUrl?: string;
  finishedAt: string;
}

export function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(path, "utf8")) as T;
  } catch (err) {
    if (isNotFound(err)) return fallback;
    throw err;
  }
}

function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as NodeJS.ErrnoException).code === "ENOENT"
  );
}

export function writeJson(path: string, value: unknown): void {
  const dir = nodePath.dirname(path);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path + ".tmp";
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, JSON.stringify(value, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, path);
}

export function logEvent(
  runDir: string,
  agent: string,
  issueKey: string,
  message: string,
  now: Date = new Date(),
): void {
  fs.mkdirSync(runDir, { recursive: true });
  const line = `${now.toISOString()} | ${agent} | ${issueKey} | ${message.replace(/\r?\n/g, " ")}\n`;
  fs.appendFileSync(nodePath.join(runDir, "night-shift.log"), line);
}