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
  return (endMs - startMs) / 3600000;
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
    const existing = rows.find(
      (row) => row.stage === result.stage && row.reason === result.reason,
    );
    if (existing) {
      existing.count += 1;
    } else {
      rows.push({ stage: result.stage, reason: result.reason, count: 1 });
    }
  }
  rows.sort((a, b) => b.count - a.count);

  const needsYou =
    input.prs.length === 0
      ? `<p>Nothing to review.</p>`
      : `<ul>${input.prs
          .map(
            (pr) =>
              `<li><strong>${escapeHtml(pr.file)}</strong> — ${pr.fixes} fix${pr.fixes === 1 ? "" : "es"}: ${linkOrText(pr.url)}</li>`,
          )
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
    max-width: 40rem;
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
  a { color: inherit; }
</style>
</head>
<body>
<h1>Night Crew morning report</h1>
<p class="meta">${escapeHtml(input.target)} — ${escapeHtml(input.date)}</p>
<p>${kept} of ${attempted} fixes kept overnight. ${input.prs.length} pull request${input.prs.length === 1 ? "" : "s"} need your review.</p>
<div class="tiles">
  <div class="tile"><span class="value">${kept}</span><span class="label">Fixes kept</span></div>
  <div class="tile"><span class="value">${rejected}</span><span class="label">Rejected</span></div>
  <div class="tile"><span class="value">${notAttempted}</span><span class="label">Not attempted</span></div>
  <div class="tile"><span class="value">${hours}</span><span class="label">Hours on shift</span></div>
  <div class="tile"><span class="value">${input.restarts}</span><span class="label">Restarts survived</span></div>
</div>
<h2>Needs you</h2>
${needsYou}
${rejectionTable}
<h2>Every attempt</h2>
<table>
<thead><tr><th>Outcome</th><th>Rule</th><th>File</th><th>Line</th><th>Message</th><th>Seconds</th><th>Reason</th></tr></thead>
<tbody>
${input.results
  .map(
    (result) =>
      `<tr><td>${escapeHtml(result.outcome)}</td><td>${escapeHtml(result.rule)}</td><td>${escapeHtml(result.file)}</td><td>${result.line}</td><td>${escapeHtml(result.message)}</td><td>${result.seconds}</td><td>${escapeHtml(result.reason)}</td></tr>`,
  )
  .join("\n")}
</tbody>
</table>
<p class="note">The backlog number only drops after you merge. Open issues before the shift: ${input.backlogBefore}.</p>
</body>
</html>
`;
}