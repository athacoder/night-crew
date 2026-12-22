export interface Issue {
  key: string;
  rule: string;
  message: string;
  component: string;
  line?: number;
  textRange?: { startLine: number; endLine: number };
  effort?: string;
  type: string;
}

export const ALLOWED_RULES: ReadonlySet<string> = new Set([
  "python:S3626",
  "python:S1481",
  "python:S125",
  "python:S1940",
  "python:S7498",
  "python:S7496",
  "python:S7500",
  "python:S7492",
]);

const EXCLUDED_PATH_PREFIXES = ["tests/", "docs/", ".github/"];

export function filePath(issue: Issue): string {
  const firstColon = issue.component.indexOf(":");
  return firstColon === -1 ? issue.component : issue.component.slice(firstColon + 1);
}

export function selectIssues(issues: Issue[]): Issue[] {
  return issues
    .filter((issue) => {
      if (!ALLOWED_RULES.has(issue.rule)) return false;
      const path = filePath(issue);
      if (!path.endsWith(".py")) return false;
      return !EXCLUDED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
    })
    .sort((a, b) => {
      const pathCompare = filePath(a).localeCompare(filePath(b));
      if (pathCompare !== 0) return pathCompare;
      return (b.line ?? 0) - (a.line ?? 0);
    });
}

export async function fetchIssues(
  projectKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<Issue[]> {
  const collected: Issue[] = [];
  let page = 1;
  let total = Number.MAX_SAFE_INTEGER;

  do {
    const url = new URL("https://sonarcloud.io/api/issues/search");
    url.searchParams.set("componentKeys", projectKey);
    url.searchParams.set("resolved", "false");
    url.searchParams.set("ps", "100");
    url.searchParams.set("p", String(page));

    const response = await fetchFn(url.toString());
    if (!response.ok) {
      throw new Error(`SonarCloud issues/search failed with HTTP status ${response.status}`);
    }

    const body = (await response.json()) as { total?: number; issues?: Issue[] };
    total = typeof body.total === "number" ? body.total : 0;
    collected.push(...(body.issues ?? []));
    page += 1;
  } while (page * 100 >= total && (page - 1) * 100 < total);

  return collected;
}

function stripHtml(text: string): string {
  return text
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export async function fetchRuleText(
  rule: string,
  organization: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const url = new URL("https://sonarcloud.io/api/rules/show");
  url.searchParams.set("key", rule);
  url.searchParams.set("organization", organization);

  const response = await fetchFn(url.toString());
  if (!response.ok) {
    throw new Error(`SonarCloud rules/show failed with HTTP status ${response.status}`);
  }

  const body = (await response.json()) as {
    rule?: {
      name?: string;
      htmlDesc?: string;
      descriptionSections?: { content: string }[];
    };
  };
  const ruleData = body.rule ?? {};
  const name = ruleData.name ?? rule;

  let text: string;
  if (typeof ruleData.htmlDesc === "string") {
    text = ruleData.htmlDesc;
  } else {
    text = (ruleData.descriptionSections ?? []).map((section) => section.content).join(" ");
  }

  return `${name}: ${stripHtml(text).slice(0, 700)}`;
}