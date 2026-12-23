import fs from "node:fs";
import nodePath from "node:path";

import { fetchIssues, fetchRuleText, filePath, selectIssues, type Issue } from "./scout.ts";
import { buildPrompt, runTirion } from "./fixer.ts";
import {
  branchFor,
  checkChange,
  commit,
  isFixed,
  prepareWorktree,
  run,
  tidy,
} from "./repo.ts";
import { publish, waitForGate } from "./publish.ts";
import { runIssue, type StepName, type StepOutput } from "./workflow.ts";
import { readJson, writeJson, logEvent, type Result } from "./store.ts";
import { renderReport } from "./report.ts";

interface PrEntry {
  file: string;
  url: string;
  number: number;
  sha: string;
}

interface CrewState {
  startedAt: string;
  backlogBefore: number;
  queue: Issue[];
  results: Result[];
  restarts: number;
  prs: PrEntry[];
}

interface Config {
  repo: string;
  projectKey: string;
  slug: string;
  base: string;
  org: string;
  python: string;
  tirion: string;
  gh: string;
  contextTokens: number;
  shiftHours: number;
  runDir: string;
  limit: number | undefined;
  modelUrl: string;
}

function readConfig(): Config {
  const env = process.env;
  const missing: string[] = [];
  const requireVar = (name: string): string => {
    const value = env[name];
    if (!value || value.length === 0) {
      missing.push(name);
    }
    return value ?? "";
  };

  const repo = requireVar("REPO");
  const python = requireVar("PYTHON");
  if (missing.length > 0) {
    process.stderr.write(
      `Missing required environment variables: ${missing.join(", ")}. ` +
        "REPO (path of the local clone) and PYTHON (path to a Python interpreter) are required.\n",
    );
    process.exit(1);
  }

  const limitRaw = env.LIMIT;
  let limit: number | undefined;
  if (limitRaw !== undefined && limitRaw.length > 0) {
    const parsed = Number(limitRaw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      process.stderr.write(`LIMIT must be a positive number, got ${JSON.stringify(limitRaw)}.\n`);
      process.exit(1);
    }
    limit = Math.floor(parsed);
  }

  return {
    repo,
    projectKey: env.PROJECT_KEY ?? "athacoder_boltons",
    slug: env.SLUG ?? "athacoder/boltons",
    base: env.BASE ?? "master",
    org: env.ORG ?? "athacoder",
    python,
    tirion: env.TIRION ?? "tirion",
    gh: env.GH ?? "gh.exe",
    contextTokens: Number(env.CONTEXT_TOKENS ?? 24576),
    shiftHours: Number(env.SHIFT_HOURS ?? 7),
    runDir: env.RUN_DIR ?? "runs/current",
    limit,
    modelUrl: env.MODEL_URL ?? "http://127.0.0.1:11434/api/version",
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function firstTwoHundred(text: string): string {
  const flat = oneLine(text);
  return flat.length > 200 ? flat.slice(0, 200) : flat;
}

function issueLine(issue: Issue): number {
  return issue.textRange?.startLine ?? issue.line ?? 0;
}

async function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const config = readConfig();
  fs.mkdirSync(config.runDir, { recursive: true });

  const statePath = nodePath.join(config.runDir, "state.json");
  const checkpointPath = nodePath.join(config.runDir, "checkpoint.json");
  const worktree = config.repo + "-night";
  const deadlineMs = config.shiftHours * 3600000;

  const rejectedThisProcess = new Map<string, string>();

  function shiftOver(): boolean {
    return Date.now() >= shiftDeadlineMs;
  }

  function log(agent: string, message: string, issueKey = "-"): void {
    logEvent(config.runDir, agent, issueKey, message);
  }

  function writeReport(): void {
    const now = new Date();
    const prFixes = new Map<string, number>();
    for (const result of state.results) {
      if (result.outcome === "kept") {
        prFixes.set(result.file, (prFixes.get(result.file) ?? 0) + 1);
      }
    }
    const prs = state.prs
      .map((entry) => ({ file: entry.file, url: entry.url, fixes: prFixes.get(entry.file) ?? 0 }))
      .filter((entry) => entry.fixes > 0);
    const html = renderReport({
      date: now.toISOString().slice(0, 10),
      target: config.slug,
      startedAt: state.startedAt,
      endedAt: nowIso(),
      backlogBefore: state.backlogBefore,
      queued: state.queue.length,
      results: state.results,
      restarts: state.restarts,
      prs,
    });
    fs.writeFileSync(nodePath.join(config.runDir, "morning-report.html"), html, "utf8");
  }

  function saveState(): void {
    writeJson(statePath, state);
  }

  async function waitOnline(issueKey: string): Promise<void> {
    while (!shiftOver()) {
      const targets = [
        "https://sonarcloud.io/api/server/version",
        "https://api.github.com",
        config.modelUrl,
      ];
      const results = await Promise.allSettled(
        targets.map(async (url) => {
          await fetch(url, { signal: AbortSignal.timeout(15000) });
        }),
      );
      const failed = results.some((result) => result.status === "rejected");
      if (!failed) {
        return;
      }
      log("Scout", "network or model server down, waiting", issueKey);
      await delay(60000);
    }
  }

  let state: CrewState;
  if (fs.existsSync(statePath)) {
    const saved = readJson<CrewState>(statePath, {} as CrewState);
    state = {
      startedAt: saved.startedAt ?? nowIso(),
      backlogBefore: saved.backlogBefore ?? 0,
      queue: saved.queue ?? [],
      results: saved.results ?? [],
      restarts: (saved.restarts ?? 0) + 1,
      prs: saved.prs ?? [],
    };
    log("Scout", "restarted");
    const killResult = await run(
      "pkill",
      ["-KILL", "-f", "--", "--prompt Fix a SonarQube issue in"],
      ".",
    );
    void killResult;
    saveState();
  } else {
    const backlog = await fetchIssues(config.projectKey);
    const queue = selectIssues(backlog).slice(0, config.limit);
    state = {
      startedAt: nowIso(),
      backlogBefore: backlog.length,
      queue,
      results: [],
      restarts: 0,
      prs: [],
    };
    saveState();
    log("Scout", `shift started, ${backlog.length} open issues, ${queue.length} queued`);
  }
  const shiftStartedMs = Date.parse(state.startedAt);
  const shiftDeadlineMs =
    Number.isNaN(shiftStartedMs) ? Date.now() + deadlineMs : shiftStartedMs + deadlineMs;

  const steps: Record<StepName, (issueKey: string) => Promise<StepOutput>> = {
    fix: async (issueKey) => {
      const issue = state.queue.find((candidate) => candidate.key === issueKey);
      if (!issue) throw new Error(`issue ${issueKey} is not in the queue`);
      const file = filePath(issue);
      await prepareWorktree(config.repo, worktree, file, config.base);
      if (await isFixed(config.repo, file, issueKey)) {
        log("Fixer", "already fixed", issueKey);
        return { skipped: true };
      }
      const source = fs.readFileSync(nodePath.join(worktree, file), "utf8");
      const ruleText = await fetchRuleText(issue.rule, config.org);
      let prompt = buildPrompt(issue, ruleText, source);
      const rejection = rejectedThisProcess.get(issueKey);
      if (rejection !== undefined) {
        prompt += `\n\nThe previous attempt was rejected: ${rejection}`;
      }
      const outcome = await runTirion(prompt, worktree, {
        command: config.tirion,
        timeoutMs: 300000,
        contextTokens: config.contextTokens,
      });
      if (!outcome.ok) {
        throw new Error(outcome.detail);
      }
      return { fixed: true };
    },
    check: async (issueKey) => {
      const issue = state.queue.find((candidate) => candidate.key === issueKey);
      if (!issue) throw new Error(`issue ${issueKey} is not in the queue`);
      const file = filePath(issue);
      if (await isFixed(config.repo, file, issueKey)) {
        log("Checker", "already fixed", issueKey);
        return { skipped: true };
      }
      await tidy(worktree, file);
      const startLine = issue.textRange?.startLine ?? issue.line ?? 0;
      const endLine = issue.textRange?.endLine ?? issue.line ?? 0;
      await checkChange(worktree, file, startLine, endLine, config.python);
      const message = `Fix ${issue.rule} in ${file}\n\n${issue.message}\nSonarQube issue: ${issue.key}`;
      await commit(worktree, file, message);
      return { committed: true };
    },
    publish: async (issueKey) => {
      const issue = state.queue.find((candidate) => candidate.key === issueKey);
      if (!issue) throw new Error(`issue ${issueKey} is not in the queue`);
      const file = filePath(issue);
      const body =
        "These are small automated SonarQube fixes. A person must review them before merging.";
      let pr = undefined!;
      for (let tryNumber = 1; ; tryNumber += 1) {
        try {
          pr = await publish(
            worktree,
            config.slug,
            branchFor(file),
            config.base,
            `Night Crew: ${file}`,
            body,
            config.gh,
          );
          break;
        } catch (err) {
          if (tryNumber === 3 || shiftOver()) {
            throw err;
          }
          await delay(15000);
          await waitOnline(issueKey);
        }
      }
      const head = await run("git", ["rev-parse", "HEAD"], worktree);
      if (head.code !== 0) {
        throw new Error(head.stderr);
      }
      const sha = head.stdout.trim();
      const existing = state.prs.find((entry) => entry.file === file);
      const entry: PrEntry = { file, url: pr.url, number: pr.number, sha };
      if (existing === undefined) {
        state.prs.push(entry);
      } else {
        existing.url = entry.url;
        existing.number = entry.number;
        existing.sha = entry.sha;
      }
      saveState();
      return { number: pr.number, url: pr.url, sha };
    },
    gate: async (issueKey) => {
      const issue = state.queue.find((candidate) => candidate.key === issueKey);
      if (!issue) throw new Error(`issue ${issueKey} is not in the queue`);
      const file = filePath(issue);
      const entry = state.prs.find((candidate) => candidate.file === file);
      if (!entry) throw new Error(`no pull request recorded for ${file}`);
      const gate = await waitForGate(
        config.projectKey,
        entry.number,
        entry.sha,
        { timeoutMs: 900000, pollMs: 15000 },
      );
      if (gate === "ERROR") {
        throw new Error("quality gate failed");
      }
      return { gate: "OK", url: entry.url };
    },
  };

  async function cleanUpAfterPublishFailure(issueKey: string): Promise<void> {
    const issue = state.queue.find((candidate) => candidate.key === issueKey);
    if (!issue) return;
    const file = filePath(issue);
    try {
      const headLog = await run("git", ["log", "-1", "--format=%B"], worktree);
      if (headLog.code !== 0 || !headLog.stdout.includes(issueKey)) {
        log("Publisher", "HEAD is not this issue's commit, no reset", issueKey);
        return;
      }
      const reset = await run("git", ["reset", "--hard", "HEAD~1"], worktree);
      if (reset.code !== 0) {
        log("Publisher", `git reset failed: ${firstTwoHundred(reset.stderr)}`, issueKey);
        return;
      }
      const count = await run(
        "git",
        ["rev-list", "--count", `${config.base}..HEAD`],
        worktree,
      );
      if (count.code !== 0) {
        log("Publisher", `git rev-list failed: ${firstTwoHundred(count.stderr)}`, issueKey);
        return;
      }
      if (Number(count.stdout.trim()) > 0) {
        const entry = state.prs.find((candidate) => candidate.file === file);
        if (entry !== undefined) {
          log("Publisher", "re-pushing branch after failed publish or gate", issueKey);
          await publish(
            worktree,
            config.slug,
            branchFor(file),
            config.base,
            `Night Crew: ${file}`,
            "These are small automated SonarQube fixes. A person must review them before merging.",
            config.gh,
          );
        }
      } else {
        const branch = branchFor(file);
        const deleted = await run("git", ["push", "origin", "--delete", branch], worktree);
        if (deleted.code !== 0) {
          log("Publisher", `branch delete failed: ${firstTwoHundred(deleted.stderr)}`, issueKey);
        } else {
          const entryIndex = state.prs.findIndex((candidate) => candidate.file === file);
          if (entryIndex >= 0) {
            state.prs.splice(entryIndex, 1);
          }
          saveState();
          log("Publisher", "removed the rejected pull request branch", issueKey);
        }
      }
    } catch (err) {
      log("Publisher", `clean-up failed: ${firstTwoHundred(String(err))}`, issueKey);
    }
  }

  async function attemptIssue(issue: Issue): Promise<Result> {
    const startedAtMs = Date.now();
    let attempts = 0;
    let last = {
      outcome: "rejected" as const,
      reason: "",
      stage: "",
    };

    while (attempts < 3 && !shiftOver()) {
      await waitOnline(issue.key);
      attempts += 1;
      const agentBefore = `attempt ${attempts}`;
      log("Scout", `${agentBefore} starting`, issue.key);
      const outcome = await runIssue(
        issue.key,
        steps,
        checkpointPath,
        (step) => {
          const agent = step === "fix" ? "Fixer" : step === "check" ? "Checker" : "Publisher";
          log(agent, `step ${step}`, issue.key);
        },
      );
      if (outcome.resumedAt !== undefined) {
        log("Scout", `resumed at ${outcome.resumedAt}`, issue.key);
      }
      if (outcome.ok) {
        const kept: Result = {
          issueKey: issue.key,
          rule: issue.rule,
          file: filePath(issue),
          line: issueLine(issue),
          message: issue.message,
          outcome: "kept",
          reason: "",
          stage: "",
          seconds: Math.round((Date.now() - startedAtMs) / 1000),
          prUrl: undefined,
          finishedAt: nowIso(),
        };
        const entry = state.prs.find((candidate) => candidate.file === filePath(issue));
        if (entry !== undefined) {
          kept.prUrl = entry.url;
        }
        log("Scout", "kept", issue.key);
        return kept;
      }

      last = { outcome: "rejected", reason: outcome.reason, stage: outcome.stage };
      if (outcome.stage === "fix" || outcome.stage === "check") {
        rejectedThisProcess.set(issue.key, outcome.reason);
        log(
          outcome.stage === "fix" ? "Fixer" : "Checker",
          `rejection at step ${outcome.stage}: ${firstTwoHundred(outcome.reason)}`,
          issue.key,
        );
      } else {
        log(
          "Publisher",
          `failure at step ${outcome.stage}: ${firstTwoHundred(outcome.reason)}; not retrying`,
          issue.key,
        );
        await cleanUpAfterPublishFailure(issue.key);
        return {
          issueKey: issue.key,
          rule: issue.rule,
          file: filePath(issue),
          line: issueLine(issue),
          message: issue.message,
          outcome: "rejected",
          reason: firstTwoHundred(outcome.reason),
          stage: outcome.stage,
          seconds: Math.round((Date.now() - startedAtMs) / 1000),
          finishedAt: nowIso(),
        };
      }
    }

    const rejected: Result = {
      issueKey: issue.key,
      rule: issue.rule,
      file: filePath(issue),
      line: issueLine(issue),
      message: issue.message,
      outcome: "rejected",
      reason: firstTwoHundred(last.reason),
      stage: last.stage,
      seconds: Math.round((Date.now() - startedAtMs) / 1000),
      finishedAt: nowIso(),
    };
    log("Scout", "rejected", issue.key);
    return rejected;
  }

  function finalizeIssue(result: Result): void {
    state.results.push(result);
    saveState();
    writeReport();
  }

  while (!shiftOver()) {
    const issue = state.queue.find(
      (candidate) => !state.results.some((result) => result.issueKey === candidate.key),
    );
    if (issue === undefined) {
      if (config.limit !== undefined) {
        break;
      }
      log("Scout", "queue empty, watching for new issues");
      const watchMs = Math.min(15 * 60000, Math.max(0, shiftDeadlineMs - Date.now()));
      if (watchMs === 0) {
        break;
      }
      await delay(watchMs);
      if (shiftOver()) {
        break;
      }
      try {
        const issues = await fetchIssues(config.projectKey);
        const selected = selectIssues(issues);
        let added = 0;
        for (const candidate of selected) {
          if (!state.queue.some((queued) => queued.key === candidate.key)) {
            state.queue.push(candidate);
            added += 1;
          }
        }
        log("Scout", `${added} new issues added to the queue`);
        saveState();
      } catch (err) {
        log("Scout", `watch failed: ${firstTwoHundred(String(err))}; continuing to watch`);
      }
      continue;
    }

    const result = await attemptIssue(issue);
    finalizeIssue(result);
  }

  writeReport();

  const kept = state.results.filter((result) => result.outcome === "kept").length;
  const rejected = state.results.length - kept;
  const hours = ((Date.now() - shiftStartedMs) / 3600000).toFixed(1);
  log("Reporter", `attempted ${state.results.length}, kept ${kept}, rejected ${rejected}, restarts ${state.restarts}, hours ${hours}`);

  if (kept > 0) {
    process.exitCode = 0;
  } else {
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`night shift failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});