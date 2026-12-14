import type { Project } from "./data";

// Build-time snapshot of each registered repository's public GitHub activity. Visitors'
// browsers never contact GitHub; the Pages workflow rebuilds on a schedule instead.
export const WEEKS = 12;
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const MAX_COMMIT_PAGES = 3;
const TITLE_LIMIT = 120;

export type Change = { sha: string; date: string; title: string; pull: number | null };
export type RepoActivity = {
  lastCommitAt: string | null;
  openIssues: number;
  openPulls: number;
  // Commits per rolling seven-day window, oldest first; the last entry ends at fetch time.
  weekly: number[];
  recent: Change[];
};
export type Activity = { fetchedAt: string; repos: Record<string, RepoActivity> };
type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;
export type FetchOptions = {
  token?: string;
  now?: Date;
  fetch?: Fetch;
  warn?: typeof console.warn;
};

const sha = /^[0-9a-f]{40}$/;
// Control, zero-width, line-separator, and bidirectional-override code points.
const unsafeRanges = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x2069],
  [0xfeff, 0xfeff],
] as const;
function safe(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  return unsafeRanges.some(([low, high]) => code >= low && code <= high) ? " " : char;
}
const mergeSubject = /^Merge pull request #([1-9]\d{0,8}) from \S+$/;

function clean(value: string): string {
  const line = [...value].map(safe).join("").replace(/\s+/g, " ").trim();
  return line.length > TITLE_LIMIT ? `${line.slice(0, TITLE_LIMIT - 1).trimEnd()}…` : line;
}
// GitHub's merge commits read "Merge pull request #41 from owner/branch", then a blank
// line, then the pull request title. The title is the meaningful part to show.
export function commitTitle(message: string): { title: string; pull: number | null } {
  const lines = message.split(/\r?\n/);
  const subject = clean(lines[0] ?? "");
  const merge = mergeSubject.exec(subject);
  if (merge?.[1]) {
    const body = lines.slice(1).find((line) => line.trim() !== "");
    return { title: body ? clean(body) : subject, pull: Number(merge[1]) };
  }
  return { title: subject, pull: null };
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function timestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
// Accepts the GitHub list-commits payload, newest first, and keeps only well-formed rows.
export function parseCommits(value: unknown): Change[] {
  if (!Array.isArray(value)) throw new Error("expected a list of commits");
  const changes: Change[] = [];
  for (const item of value) {
    const row = record(item);
    const commit = record(row.commit);
    const date = timestamp(record(commit.committer).date);
    if (typeof row.sha !== "string" || !sha.test(row.sha) || !date) continue;
    if (typeof commit.message !== "string") continue;
    const { title, pull } = commitTitle(commit.message);
    if (title) changes.push({ sha: row.sha, date, title, pull });
  }
  return changes.sort((a, b) => b.date.localeCompare(a.date));
}
export function weeklyCounts(changes: Change[], now: Date): number[] {
  const weekly = new Array<number>(WEEKS).fill(0);
  for (const change of changes) {
    const age = now.getTime() - Date.parse(change.date);
    const week = Math.floor(Math.max(age, 0) / WEEK);
    if (week < WEEKS) weekly[WEEKS - 1 - week] = (weekly[WEEKS - 1 - week] ?? 0) + 1;
  }
  return weekly;
}
export function repoPath(repository: string): string {
  const path = new URL(repository).pathname.slice(1);
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(path))
    throw new Error(`Unsupported repository URL: ${repository}`);
  return path;
}
async function repoActivity(path: string, get: (url: string) => Promise<unknown>, now: Date) {
  const api = `https://api.github.com/repos/${path}`;
  const since = new Date(now.getTime() - WEEKS * WEEK).toISOString();
  const [repo, pulls] = await Promise.all([get(api), get(`${api}/pulls?state=open&per_page=100`)]);
  let changes: Change[] = [];
  for (let page = 1; page <= MAX_COMMIT_PAGES; page++) {
    const batch = await get(`${api}/commits?since=${since}&per_page=100&page=${page}`);
    changes = changes.concat(parseCommits(batch));
    if (!Array.isArray(batch) || batch.length < 100) break;
  }
  const weekly = weeklyCounts(changes, now);
  if (changes.length === 0) changes = parseCommits(await get(`${api}/commits?per_page=10`));
  if (!Array.isArray(pulls)) throw new Error("expected a list of pull requests");
  const openTotal = record(repo).open_issues_count;
  const openIssues = typeof openTotal === "number" ? Math.max(openTotal - pulls.length, 0) : 0;
  return {
    lastCommitAt: changes[0]?.date ?? null,
    openIssues,
    openPulls: pulls.length,
    weekly,
    recent: changes.slice(0, 10),
  } satisfies RepoActivity;
}
export async function fetchActivity(
  projects: Project[],
  options: FetchOptions = {},
): Promise<Activity> {
  const now = options.now ?? new Date();
  const fetcher: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const warn = options.warn ?? console.warn;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "genairosity-site-build",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const get = async (url: string) => {
    const response = await fetcher(url, { headers });
    if (!response.ok) throw new Error(`GitHub API ${response.status} for ${url}`);
    return response.json();
  };
  const repos: Record<string, RepoActivity> = {};
  await Promise.all(
    projects.map(async (project) => {
      try {
        repos[project.id] = await repoActivity(repoPath(project.repository), get, now);
      } catch (error) {
        // One unreachable repository should not block publishing the rest of the site.
        warn(`Skipping activity for ${project.id}: ${(error as Error).message}`);
      }
    }),
  );
  return { fetchedAt: now.toISOString(), repos };
}
