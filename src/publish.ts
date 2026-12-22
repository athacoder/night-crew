import { type Runner, run } from "./repo.ts";

export interface PullRequest {
  number: number;
  url: string;
}

async function listOpenPullRequests(
  gh: string,
  slug: string,
  branch: string,
  cwd: string,
  exec: Runner,
): Promise<PullRequest[]> {
  const listed = await exec(
    gh,
    ["pr", "list", "--repo", slug, "--head", branch, "--state", "open", "--json", "number,url"],
    cwd,
  );
  if (listed.code !== 0) {
    throw new Error(listed.stderr);
  }
  const parsed: unknown = JSON.parse(listed.stdout);
  if (!Array.isArray(parsed)) {
    throw new Error("gh pr list did not return a JSON array");
  }
  const pulls: PullRequest[] = [];
  for (const entry of parsed) {
    if (
      entry !== null &&
      typeof entry === "object" &&
      typeof (entry as { number?: unknown }).number === "number" &&
      typeof (entry as { url?: unknown }).url === "string"
    ) {
      pulls.push({ number: (entry as { number: number }).number, url: (entry as { url: string }).url });
    }
  }
  return pulls;
}

export async function publish(
  worktree: string,
  slug: string,
  branch: string,
  base: string,
  title: string,
  body: string,
  gh: string,
  exec: Runner = run,
): Promise<PullRequest> {
  const pushed = await exec(
    "git",
    ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`],
    worktree,
  );
  if (pushed.code !== 0) {
    throw new Error(pushed.stderr);
  }

  const existing = await listOpenPullRequests(gh, slug, branch, worktree, exec);
  if (existing.length > 0) {
    return existing[0];
  }

  const created = await exec(
    gh,
    [
      "pr",
      "create",
      "--repo",
      slug,
      "--base",
      base,
      "--head",
      branch,
      "--title",
      title,
      "--body",
      body,
    ],
    worktree,
  );
  if (created.code !== 0) {
    throw new Error(created.stderr);
  }

  const afterCreate = await listOpenPullRequests(gh, slug, branch, worktree, exec);
  if (afterCreate.length === 0) {
    throw new Error("no open pull request found after creating one");
  }
  return afterCreate[0];
}

export type Gate = "OK" | "ERROR";

interface SonarPullRequest {
  key: string;
  commit?: { sha?: string };
  status?: { qualityGateStatus?: string };
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export async function waitForGate(
  projectKey: string,
  pr: number,
  sha: string,
  options: { timeoutMs: number; pollMs: number },
  fetchFn: typeof fetch = fetch,
): Promise<Gate> {
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() < deadline) {
    const url = `https://sonarcloud.io/api/project_pull_requests/list?project=${encodeURIComponent(projectKey)}`;
    try {
      const response = await fetchFn(url);
      if (response.ok) {
        const parsed: unknown = await response.json();
        const pullRequests: unknown =
          parsed !== null && typeof parsed === "object" ? (parsed as { pullRequests?: unknown }).pullRequests : undefined;
        if (Array.isArray(pullRequests)) {
          for (const entry of pullRequests) {
            const pull = entry as SonarPullRequest;
            if (pull === null || typeof pull !== "object") continue;
            if (String(pull.key) !== String(pr)) continue;
            if (pull.commit?.sha !== sha) continue;
            const status = pull.status?.qualityGateStatus;
            if (status === "OK" || status === "ERROR") {
              return status;
            }
          }
        }
      }
    } catch {
      // A failed request also just waits.
    }
    await delay(options.pollMs);
  }
  throw new Error("quality gate not ready");
}