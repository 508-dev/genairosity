import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Activity, type Change, fetchActivity, type RepoActivity, WEEKS } from "./activity";
import { type Candidate, HUB, loadData, type Project } from "./data";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
export function basePath(value = ""): string {
  const base = value.replace(/\/$/, "");
  if (base !== "" && !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(base))
    throw new Error("SITE_BASE_PATH must be empty or a safe URL path such as /genairosity");
  return base;
}
// Bun 1.4.0 supplies this API; the older, pinned type package does not declare it.
const markdown = (
  Bun as typeof Bun & {
    markdown: { html(source: string, options: Record<string, boolean>): string };
  }
).markdown;
export async function renderMarkdown(source: string): Promise<string> {
  const html = markdown.html(source, { noHtmlBlocks: true, noHtmlSpans: true, tagFilter: true });
  return new HTMLRewriter()
    .on("a", {
      element(element) {
        const href = element.getAttribute("href") ?? "";
        if (!/^(?:https?:\/\/|mailto:|#|\.?\.?\/)/i.test(href)) element.removeAttribute("href");
      },
    })
    .on("img", {
      element(element) {
        element.remove();
      },
    })
    .transform(new Response(html))
    .text();
}
function layout(title: string, description: string, body: string, base: string): string {
  const e = escapeHtml;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)}</title><meta name="description" content="${e(description)}">
<meta name="theme-color" content="#f5f3e9"><meta property="og:title" content="${e(title)}"><meta property="og:description" content="${e(description)}"><meta property="og:type" content="website">
<link rel="icon" href="${base}/assets/mark.svg" type="image/svg+xml"><link rel="stylesheet" href="${base}/assets/style.css"><script src="${base}/assets/live.js" defer></script></head>
<body><a class="skip-link" href="#main">Skip to content</a><header class="site-header wrap">
<a class="wordmark" href="${base}/" aria-label="Genairosity home"><img src="${base}/assets/mark.svg" width="31" height="31" alt="">genairosity<span>.</span></a>
<nav aria-label="Main navigation"><a href="${base}/#projects">Projects</a><a href="${base}/#candidates">Investigations</a><a href="${base}/principles/">Principles</a><a href="${base}/contribute/">Contribute <span aria-hidden="true">↗</span></a></nav></header>
${body}
<footer class="site-footer wrap"><div><a class="wordmark" href="${base}/">genairosity.</a><p>Useful software belongs to everyone.</p></div><div class="footer-links"><a href="https://508.dev">An initiative from 508.dev ↗</a><a href="${HUB}">Source &amp; conversations ↗</a><a href="${HUB}/blob/main/NOTICE.md">Licensing &amp; provenance ↗</a></div><p class="fine-print">Free and open source. No warranty. Reference product names identify research subjects; no affiliation or endorsement is implied.</p></footer></body></html>`;
}
function candidateCard(candidate: Candidate, index: number): string {
  const e = escapeHtml;
  return `<article class="candidate" id="candidate-${e(candidate.id)}"><span class="candidate-number">${String(index + 1).padStart(2, "0")}</span><div class="candidate-title"><p class="eyebrow">${e(candidate.category)}</p><h3>${e(candidate.name)}</h3></div><div class="candidate-copy"><p>${e(candidate.summary)}</p><p class="research-question">${e(candidate.question)}</p></div><a class="candidate-link" href="${e(candidate.issueUrl ?? `${HUB}/issues?q=is%3Aissue+label%3Anomination`)}" aria-label="${e(`Discuss ${candidate.name} investigation`)}">Join the investigation <span aria-hidden="true">↗</span></a></article>`;
}
const phases = ["research", "planning", "implementation", "usable"] as const;
const dateFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
});
// Static text is an absolute UTC date; site/live.js rewrites it relative to the reader.
function time(iso: string, withClock = false): string {
  const date = new Date(iso);
  const clock = withClock ? `, ${iso.slice(11, 16)} UTC` : "";
  return `<time datetime="${escapeHtml(iso)}" data-relative>${dateFormat.format(date)}${clock}</time>`;
}
function plural(count: number, noun: string): string {
  return `${count.toLocaleString("en")} ${noun}${count === 1 ? "" : "s"}`;
}
function phaseTrack(status: Project["status"]): string {
  const current = phases.indexOf(status as (typeof phases)[number]);
  if (current < 0) return `<p class="status status-${status}">${escapeHtml(status)}</p>`;
  const steps = phases.map((phase, index) => {
    const state =
      index < current
        ? ' class="phase-done"'
        : index === current
          ? ' class="phase-current" aria-current="step"'
          : "";
    return `<li${state}>${phase}</li>`;
  });
  return `<ol class="phase-track" aria-label="Project phase: ${status}">${steps.join("")}</ol>`;
}
// Rounded data-end, square at the baseline: 12 columns on one scale shared by every card.
function sparkline(weekly: number[], scale: number): string {
  const [height, slot, bar] = [36, 14, 12];
  const columns = weekly.map((count, index) => {
    const ago = weekly.length - 1 - index;
    const label = `${plural(count, "commit")}, ${ago === 0 ? "past 7 days" : `${ago * 7 + 7} to ${ago * 7} days ago`}`;
    const h =
      count === 0 ? 0 : Math.max(2, Math.round((count / Math.max(scale, 1)) * (height - 2)));
    const x = index * slot;
    const r = Math.min(4, h, bar / 2);
    const shape =
      h === 0
        ? `<rect x="${x}" y="${height - 1}" width="${bar}" height="1" class="spark-empty"/>`
        : `<path d="M${x} ${height}V${height - h + r}A${r} ${r} 0 0 1 ${x + r} ${height - h}H${x + bar - r}A${r} ${r} 0 0 1 ${x + bar} ${height - h + r}V${height}Z"${ago === 0 ? ' class="spark-now"' : ""}/>`;
    return `<g><title>${label}</title>${shape}<rect x="${x - 1}" y="0" width="${slot}" height="${height}" class="spark-hit"/></g>`;
  });
  const summary = `Commits per week over the last ${WEEKS} weeks, oldest first: ${weekly.join(", ")}`;
  return `<svg class="sparkline" viewBox="-1 0 ${weekly.length * slot} ${height}" width="${weekly.length * slot}" height="${height}" role="img" aria-label="${summary}">${columns.join("")}</svg>`;
}
function changeList(changes: Change[], repository: string, limit: number): string {
  const repo = escapeHtml(repository);
  const items = changes.slice(0, limit).map((change) => {
    const href = change.pull ? `${repo}/pull/${change.pull}` : `${repo}/commit/${change.sha}`;
    const ref = change.pull ? `#${change.pull}` : change.sha.slice(0, 7);
    return `<li><a href="${href}">${escapeHtml(change.title)}</a><span class="change-meta"><code>${ref}</code> · ${time(change.date)}</span></li>`;
  });
  return `<ol class="changes">${items.join("")}</ol>`;
}
function liveActivity(
  project: Project,
  repo: RepoActivity | undefined,
  scale: number,
  limit: number,
) {
  if (!repo)
    return `<p class="activity-missing">Live activity isn’t part of this build. Follow the work in the <a href="${escapeHtml(project.repository)}">repository ↗</a>.</p>`;
  const repository = escapeHtml(project.repository);
  const total = repo.weekly.reduce((sum, count) => sum + count, 0);
  const last = repo.lastCommitAt ? time(repo.lastCommitAt) : "None yet";
  const recent = repo.recent.length
    ? `<h4 class="eyebrow">Recent changes</h4>${changeList(repo.recent, project.repository, limit)}`
    : "";
  return `<div class="pulse">${sparkline(repo.weekly, scale)}<p><strong>${plural(total, "commit")}</strong> in ${WEEKS} weeks</p></div>
<dl class="project-stats"><div><dt>Last commit</dt><dd>${last}</dd></div><div><dt>Open issues</dt><dd><a href="${repository}/issues">${repo.openIssues}</a></dd></div><div><dt>Open PRs</dt><dd><a href="${repository}/pulls">${repo.openPulls}</a></dd></div></dl>${recent}`;
}
function activityScale(activity: Activity | null): number {
  return Math.max(1, ...Object.values(activity?.repos ?? {}).flatMap((repo) => repo.weekly));
}
function projectCard(project: Project, base: string, activity: Activity | null): string {
  const e = escapeHtml;
  const live = liveActivity(project, activity?.repos[project.id], activityScale(activity), 3);
  return `<article class="project-card"><div class="project-head">${phaseTrack(project.status)}<h3><a href="${base}/projects/${project.id}/">${e(project.name)}</a></h3><p class="project-summary">${e(project.summary)}</p></div><div class="project-activity">${live}</div><div class="project-links"><a href="${e(project.repository)}">Repository ↗</a><a href="${base}/projects/${project.id}/">Details →</a></div></article>`;
}
function latestChange(projects: Project[], activity: Activity | null): string {
  const latest = projects
    .flatMap((project) => {
      const change = activity?.repos[project.id]?.recent[0];
      return change ? [{ project, change }] : [];
    })
    .sort((a, b) => b.change.date.localeCompare(a.change.date))[0];
  if (!latest) return "";
  const { project, change } = latest;
  return `<a class="hero-latest" href="#projects"><span class="live-dot" aria-hidden="true"></span><span class="hero-latest-label">Latest commit</span><span><strong>${escapeHtml(project.name)}</strong> · ${escapeHtml(change.title)} · ${time(change.date)}</span></a>`;
}
function byRecentActivity(projects: Project[], activity: Activity | null): Project[] {
  const last = (project: Project) => activity?.repos[project.id]?.lastCommitAt ?? "";
  return [...projects].sort((a, b) => last(b).localeCompare(last(a)));
}
export async function build(
  root: string,
  prefix = "",
  output = join(root, "dist"),
  activity: Activity | null = null,
) {
  const base = basePath(prefix);
  const domain = (
    await Bun.file(join(root, "site", "CNAME"))
      .text()
      .catch(() => "")
  ).trim();
  if (domain !== "" && base !== "")
    throw new Error(
      `site/CNAME serves ${domain} at the domain root; SITE_BASE_PATH must be empty, not ${base}`,
    );
  const { projects, candidates } = loadData(root);
  const stamp = activity
    ? ` The board is rebuilt from GitHub about once an hour; last checked ${time(activity.fetchedAt, true)}.`
    : "";
  let home = await readFile(join(root, "site/home.html"), "utf8");
  const replacements: Record<string, string> = {
    BASE: base,
    CANDIDATE_COUNT: String(candidates.length).padStart(2, "0"),
    PROJECT_COUNT: String(projects.length).padStart(2, "0"),
    ACTIVITY_STAMP: stamp,
    HERO_LATEST: latestChange(projects, activity),
    CANDIDATES: candidates.map(candidateCard).join("\n"),
    PROJECTS: projects.length
      ? `<div class="project-grid">${byRecentActivity(projects, activity)
          .map((project) => projectCard(project, base, activity))
          .join("")}</div>`
      : '<div class="empty-projects"><span class="empty-symbol" aria-hidden="true">＋</span><div><h3>The first chapter is research.</h3><p>No projects are registered yet. We’re building the foundation: a clear process, a reusable devkit, and good questions to start with.</p></div><a class="text-link" href="https://github.com/508-dev/genairosity/blob/main/docs/project-setup.md">Explore the project devkit ↗</a></div>',
  };
  home = home.replace(/\{\{\s*([A-Z_]+)\s*\}\}/g, (_, key: string) => {
    const value = replacements[key];
    if (value === undefined) throw new Error(`Unknown site template variable: ${key}`);
    return value;
  });
  const pages: Record<string, string> = {
    "index.html": layout(
      "Genairosity — Useful software. Freely yours.",
      "A software-freedom initiative from 508.dev. Research useful workflows, build free alternatives, and contribute with your tools of choice.",
      home,
      base,
    ),
  };
  for (const [slug, title] of [
    ["contribute", "Contribute"],
    ["principles", "Our principles"],
  ]) {
    const prose = await renderMarkdown(await readFile(join(root, "content", `${slug}.md`), "utf8"));
    pages[`${slug}/index.html`] = layout(
      `${title} — Genairosity`,
      `${title}: useful software belongs to everyone.`,
      `<main id="main" class="document wrap"><a class="back-link" href="${base}/">← Back to the initiative</a><article class="prose">${prose}</article></main>`,
      base,
    );
  }
  for (const project of projects) {
    const rendered = await renderMarkdown(
      await readFile(join(root, "content/projects", `${project.id}.md`), "utf8"),
    );
    // Lift the detail's leading title above the two columns so the live panel follows it.
    const title = /^\s*<h1[^>]*>[\s\S]*?<\/h1>/.exec(rendered);
    const heading = title ? title[0].trim() : `<h1>${escapeHtml(project.name)}</h1>`;
    const prose = title ? rendered.slice(title[0].length) : rendered;
    const header = `<a class="back-link" href="${base}/#projects">← All projects</a><p class="eyebrow">${escapeHtml(project.status)} · Registry updated ${escapeHtml(project.updated)}</p><div class="prose">${heading}</div>`;
    const live = `<section class="project-live" aria-labelledby="live-title"><div class="project-live-heading"><h2 id="live-title" class="eyebrow"><span class="live-dot" aria-hidden="true"></span>Live from the repository</h2>${activity ? `<p>Checked ${time(activity.fetchedAt, true)}</p>` : ""}</div>${phaseTrack(project.status)}${liveActivity(project, activity?.repos[project.id], activityScale(activity), 8)}</section>`;
    pages[`projects/${project.id}/index.html`] = layout(
      `${project.name} — Genairosity`,
      project.summary,
      `<main id="main" class="document wrap">${header}<div class="project-layout">${live}<div class="project-body"><article class="prose">${prose}</article><p><a class="button" href="${escapeHtml(project.repository)}">Open repository ↗</a></p></div></div></main>`,
      base,
    );
  }
  pages["404.html"] = layout(
    "Page not found — Genairosity",
    "This page could not be found.",
    `<main id="main" class="document wrap"><h1>Nothing here. Yet.</h1><p>That page may have moved.</p><a class="button" href="${base}/">Back to Genairosity →</a></main>`,
    base,
  );
  await rm(output, { recursive: true, force: true });
  for (const [path, html] of Object.entries(pages)) {
    await mkdir(dirname(join(output, path)), { recursive: true });
    await Bun.write(join(output, path), html);
  }
  await mkdir(join(output, "assets"), { recursive: true });
  for (const name of ["style.css", "mark.svg", "freedom.svg", "live.js"])
    await cp(join(root, "site", name), join(output, "assets", name));
  await Bun.write(join(output, ".nojekyll"), "");
  if (domain !== "") await Bun.write(join(output, "CNAME"), `${domain}\n`);
  return {
    output,
    pages: Object.keys(pages),
    projects: projects.length,
    candidates: candidates.length,
  };
}
// SITE_ACTIVITY=github fetches the registered repositories' public activity. Tests and
// default local builds stay offline and deterministic.
export async function siteActivity(root: string): Promise<Activity | null> {
  if (!process.env.SITE_ACTIVITY) return null;
  if (process.env.SITE_ACTIVITY !== "github")
    throw new Error("SITE_ACTIVITY must be unset or github");
  const { projects } = loadData(root);
  const activity = await fetchActivity(projects, { token: process.env.GITHUB_TOKEN });
  // Total failure suggests an outage or bad token; failing keeps the last good site live.
  if (projects.length > 0 && Object.keys(activity.repos).length === 0)
    throw new Error("Could not read activity for any registered repository");
  return activity;
}
if (import.meta.main) {
  const root = process.cwd();
  const activity = await siteActivity(root);
  const result = await build(root, process.env.SITE_BASE_PATH, undefined, activity);
  if (activity)
    console.log(`Fetched activity for ${Object.keys(activity.repos).length} repositories`);
  console.log(`Built ${result.pages.length} pages in ${result.output}`);
}
