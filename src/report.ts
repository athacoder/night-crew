import type { Result } from "./store.ts";

export interface ReportInput {
  date: string;
  target: string;
  startedAt: string;
  endedAt: string;
  backlogBefore: number;
  queued: number;
  results: Result[];
  restarts: number;
  prs: { file: string; url: string; fixes: number }[];
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function linkOrText(url: string): string {
  if (url.startsWith("https://")) {
    return `<a href="${escapeHtml(url)}" rel="noopener">${escapeHtml(url)}</a>`;
  }
  return escapeHtml(url);
}

function hoursBetween(startedAt: string, endedAt: string): number {
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return 0;
  return Math.max(0, (endMs - startMs) / 3600000);
}

function formatSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

export function renderReport(input: ReportInput): string {
  const kept = input.results.filter((r) => r.outcome === "kept").length;
  const attempted = input.results.length;
  const rejected = attempted - kept;
  const notAttempted = Math.max(0, input.queued - attempted);
  const hours = hoursBetween(input.startedAt, input.endedAt).toFixed(1);

  const rows: { stage: string; reason: string; count: number }[] = [];
  for (const result of input.results) {
    if (result.outcome !== "rejected") continue;
    const shortReason =
      result.reason.split(": ", 1)[0]?.trim() || "no reason recorded";
    const existing = rows.find(
      (row) => row.stage === result.stage && row.reason === shortReason,
    );
    if (existing) {
      existing.count += 1;
    } else {
      rows.push({ stage: result.stage, reason: shortReason, count: 1 });
    }
  }
  rows.sort((a, b) => b.count - a.count);

  const prsByFixes = [...input.prs].sort((a, b) => b.fixes - a.fixes);

  const prSentence =
    input.prs.length === 1
      ? "1 pull request needs your review."
      : `${input.prs.length} pull requests need your review.`;

  const summary =
    attempted > 0
      ? `<p>${kept} of ${attempted} fixes kept overnight. ${prSentence}</p>
	<p class="meta">${input.backlogBefore} open issues before the shift, ${input.queued} queued, ${attempted} attempted.</p>`
      : "<p>No fixes were attempted. Nothing to review.</p>";

  const needsYou =
    input.prs.length === 0
      ? `<p>Nothing to review.</p>`
      : `<ul>${prsByFixes
          .map((pr) => {
            const keptForFile = input.results.filter(
              (r) => r.outcome === "kept" && r.file === pr.file,
            );
            const keptList = keptForFile
              .map(
                (r) =>
                  `<li>line ${r.line}: ${escapeHtml(r.message)} (${escapeHtml(r.rule)})</li>`,
              )
              .join("");
            const details =
              keptForFile.length > 0
                ? `<details><summary>Show fixes</summary><ul>${keptList}</ul></details>`
                : "";
            return `<li><strong>${escapeHtml(pr.file)}</strong> — ${pr.fixes} fix${pr.fixes === 1 ? "" : "es"}: ${linkOrText(pr.url)}${details}</li>`;
          })
          .join("")}</ul>`;

  const rejectionTable =
    rows.length === 0
      ? ""
      : `<h2>Why fixes were rejected</h2>
<table>
<thead><tr><th>Stage</th><th>Reason</th><th>Count</th></tr></thead>
<tbody>
${rows
  .map(
    (row) =>
      `<tr><td>${escapeHtml(row.stage)}</td><td>${escapeHtml(row.reason)}</td><td>${row.count}</td></tr>`,
  )
  .join("\n")}
</tbody>
</table>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Night Crew morning report — ${escapeHtml(input.date)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --fg: #1a1a2e;
    --muted: #555577;
    --card-bg: #f4f4fa;
    --border: #d0d0e0;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #16161f;
      --fg: #e8e8f0;
      --muted: #a0a0c0;
      --card-bg: #22222e;
      --border: #3a3a4e;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0 auto;
    max-width: 60rem;
    padding: 1rem;
    background: var(--bg);
    color: var(--fg);
    font-family: system-ui, -apple-system, sans-serif;
    line-height: 1.5;
  }
  h1 { font-size: 1.4rem; margin-bottom: 0.2rem; }
  h2 { font-size: 1.1rem; margin-top: 1.5rem; border-bottom: 1px solid var(--border); padding-bottom: 0.25rem; }
  .meta { color: var(--muted); margin-top: 0; }
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
    gap: 0.75rem;
    margin-top: 1rem;
  }
  .tile {
    background: var(--card-bg);
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    padding: 0.75rem;
    text-align: center;
  }
  .tile .value { font-size: 1.6rem; font-weight: 700; display: block; }
  .tile .label { color: var(--muted); font-size: 0.8rem; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.85rem;
  }
  th, td {
    text-align: left;
    padding: 0.35rem 0.5rem;
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
  }
  th { color: var(--muted); }
  .note { color: var(--muted); font-size: 0.85rem; margin-top: 2rem; }
  ul { padding-left: 1.2rem; }
  .scroll { overflow-x: auto; }
  .scroll table { min-width: 44rem; }
  a { color: inherit; }
</style>
</head>
<body>
<h1>Night Crew morning report</h1>
<p class="meta">${escapeHtml(input.target)} — ${escapeHtml(input.date)}</p>
${summary}
<div class="tiles">
  <div class="tile"><span class="value">${kept}</span><span class="label">Fixes kept</span></div>
  <div class="tile"><span class="value">${rejected}</span><span class="label">Rejected</span></div>
  <div class="tile"><span class="value">${notAttempted}</span><span class="label">Not attempted</span></div>
  <div class="tile"><span class="value">${hours}</span><span class="label">Hours since start</span></div>
  <div class="tile"><span class="value">${input.restarts}</span><span class="label">Restarts survived</span></div>
</div>
<h2>Needs you</h2>
${needsYou}
${rejectionTable}
<h2>Every attempt</h2>
<div class="scroll">
<table>
<thead><tr><th>Outcome</th><th>Rule</th><th>File</th><th>Line</th><th>Message</th><th>Time</th><th>Reason</th></tr></thead>
<tbody>
${input.results
  .map((result) => {
    const outcomeText = escapeHtml(result.outcome);
    const outcome =
      result.prUrl?.startsWith("https://")
        ? `<a href="${escapeHtml(result.prUrl)}" rel="noopener">${outcomeText}</a>`
        : outcomeText;
    const reason = result.reason;
    const reasonText =
      reason.length > 160 ? `${escapeHtml(reason.slice(0, 160))}...` : escapeHtml(reason);
    return `<tr><td>${outcome}</td><td>${escapeHtml(result.rule)}</td><td>${escapeHtml(result.file)}</td><td>${result.line}</td><td>${escapeHtml(result.message)}</td><td>${formatSeconds(result.seconds)}</td><td>${reasonText}</td></tr>`;
  })
  .join("\n")}
</tbody>
</table>
</div>
<p class="note">The backlog number only drops after you merge. Open issues before the shift: ${input.backlogBefore}.</p>
</body>
</html>
`;
}