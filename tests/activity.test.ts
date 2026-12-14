import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type Activity,
  commitTitle,
  fetchActivity,
  parseCommits,
  WEEKS,
  weeklyCounts,
} from "../scripts/activity";
import { build } from "../scripts/build";
import type { Project } from "../scripts/data";

const root = dirname(import.meta.dir);
const scratch = mkdtempSync(join(tmpdir(), "genairosity-activity-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const now = new Date("2026-12-14T12:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const sha = (digit: string) => digit.repeat(40);
const commit = (digit: string, date: string, message: string) => ({
  sha: sha(digit),
  commit: { message, committer: { date } },
});
const project = (id: string): Project => ({
  id,
  name: id,
  summary: "A bounded example workflow.",
  repository: `https://github.com/example/${id}`,
  status: "research",
  license: "AGPL-3.0-or-later",
  maintainer: "example",
  nominationUrl: "https://github.com/508-dev/genairosity/issues/1",
  updated: "2026-10-07",
});

describe("commit summaries", () => {
  test("shows a merged pull request's title instead of GitHub's merge subject", () => {
    expect(
      commitTitle("Merge pull request #41 from 508-dev/impl-09\n\nIMPL-09: inch readouts"),
    ).toEqual({ title: "IMPL-09: inch readouts", pull: 41 });
    expect(commitTitle("Merge pull request #7 from a/b")).toEqual({
      title: "Merge pull request #7 from a/b",
      pull: 7,
    });
    expect(commitTitle("Add the grid\n\nLong body text.")).toEqual({
      title: "Add the grid",
      pull: null,
    });
  });
  test("strips control and bidirectional characters and bounds length", () => {
    const hostile = `Fix\u202e\u0007 thing\u2066 ${"x".repeat(300)}`;
    const { title } = commitTitle(hostile);
    expect(title.startsWith("Fix thing x")).toBe(true);
    expect(title.length).toBe(120);
    expect(title.endsWith("…")).toBe(true);
    const unsafe = [0x07, 0x202e, 0x2066].map((code) => String.fromCodePoint(code));
    expect(unsafe.some((char) => title.includes(char))).toBe(false);
  });
  test("keeps only well-formed commits, newest first", () => {
    const parsed = parseCommits([
      commit("a", daysAgo(3), "Older"),
      commit("b", daysAgo(1), "Newer"),
      { sha: "not-a-sha", commit: { message: "Bad", committer: { date: daysAgo(1) } } },
      commit("c", "not a date", "Bad date"),
      { sha: sha("d"), commit: { message: 42, committer: { date: daysAgo(1) } } },
      null,
    ]);
    expect(parsed.map((change) => change.title)).toEqual(["Newer", "Older"]);
    expect(() => parseCommits({ message: "Not Found" })).toThrow();
  });
  test("counts commits in rolling seven-day windows ending at fetch time", () => {
    const changes = parseCommits([
      commit("a", daysAgo(0.5), "Today"),
      commit("b", daysAgo(6.9), "This week"),
      commit("c", daysAgo(7.1), "Last week"),
      commit("d", daysAgo(83), "Oldest window"),
      commit("e", daysAgo(85), "Too old"),
      commit("f", new Date(now.getTime() + 60_000).toISOString(), "Clock skew"),
    ]);
    const weekly = weeklyCounts(changes, now);
    expect(weekly).toHaveLength(WEEKS);
    expect(weekly.at(-1)).toBe(3);
    expect(weekly.at(-2)).toBe(1);
    expect(weekly[0]).toBe(1);
    expect(weekly.reduce((sum, count) => sum + count, 0)).toBe(5);
  });
});

describe("fetching activity", () => {
  test("reads public repository data, authenticates, and skips unreadable repositories", async () => {
    const requests: { url: string; auth?: string }[] = [];
    const warnings: string[] = [];
    const respond = (body: unknown, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(body), { status }));
    const activity = await fetchActivity([project("active"), project("quiet"), project("gone")], {
      now,
      token: "test-token",
      warn: (message: string) => warnings.push(message),
      fetch: (url, init) => {
        requests.push({ url, auth: init.headers.Authorization });
        const path = new URL(url).pathname;
        if (path.startsWith("/repos/example/gone")) return respond({ message: "Not Found" }, 404);
        if (path.endsWith("/pulls")) return respond(path.includes("active") ? [{}, {}] : []);
        if (path.endsWith("/commits")) {
          const windowed = new URL(url).searchParams.has("since");
          if (path.includes("active"))
            return respond([
              commit("a", daysAgo(1), "Merge pull request #3 from x/y\n\nShip the grid"),
            ]);
          return respond(windowed ? [] : [commit("b", daysAgo(200), "Establish baseline")]);
        }
        return respond({ open_issues_count: 5 });
      },
    });
    expect(activity.fetchedAt).toBe(now.toISOString());
    expect(Object.keys(activity.repos).sort()).toEqual(["active", "quiet"]);
    expect(activity.repos.active).toMatchObject({
      openIssues: 3,
      openPulls: 2,
      lastCommitAt: daysAgo(1),
      recent: [{ title: "Ship the grid", pull: 3 }],
    });
    expect(activity.repos.active?.weekly.at(-1)).toBe(1);
    expect(activity.repos.quiet).toMatchObject({
      openIssues: 5,
      lastCommitAt: daysAgo(200),
      weekly: new Array(WEEKS).fill(0),
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("gone");
    expect(requests.every((request) => request.url.startsWith("https://api.github.com/"))).toBe(
      true,
    );
    expect(requests.every((request) => request.auth === "Bearer test-token")).toBe(true);
  });
});

describe("activity board", () => {
  const activity: Activity = {
    fetchedAt: now.toISOString(),
    repos: {
      librequilt: {
        lastCommitAt: daysAgo(1),
        openIssues: 4,
        openPulls: 1,
        weekly: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 9],
        recent: [
          { sha: sha("a"), date: daysAgo(1), title: "<script>alert(1)</script> & co", pull: 12 },
          { sha: sha("b"), date: daysAgo(2), title: "Direct commit", pull: null },
          ...["c", "d", "e", "f", "1", "2", "3", "4"].map((digit, index) => ({
            sha: sha(digit),
            date: daysAgo(3 + index),
            title: `Change ${digit}`,
            pull: null,
          })),
        ],
      },
    },
  };
  test("renders escaped recent changes, stats, and a timestamp from a snapshot", async () => {
    const output = join(scratch, "live");
    await build(root, "", output, activity);
    const home = readFileSync(join(output, "index.html"), "utf8");
    expect(home).not.toContain("<script>alert");
    expect(home).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
    expect(home).toContain('href="https://github.com/508-dev/librequilt/pull/12"');
    expect(home).toContain(`href="https://github.com/508-dev/librequilt/commit/${sha("b")}"`);
    expect(home).toContain('class="hero-latest"');
    expect(home).toContain(`datetime="${now.toISOString()}"`);
    expect(home).toContain("11 commits</strong> in 12 weeks");
    expect(home).toContain('aria-label="Project phase: implementation"');
    // Only three changes per card on the homepage; most recently active project first.
    expect(home).not.toContain("Change d");
    expect(home.indexOf("librequilt</a></h3>")).toBeLessThan(
      home.indexOf("librebrewreports</a></h3>"),
    );
    // Repositories without a snapshot say so instead of showing stale or empty data.
    expect(home).toContain("Live activity isn’t part of this build");
    const detail = readFileSync(join(output, "projects/librequilt/index.html"), "utf8");
    expect(detail).toContain("Change 2");
    expect(detail).not.toContain("Change 3");
    expect(detail.indexOf("<h1")).toBeLessThan(detail.indexOf('class="project-live"'));
  });
  test("offline builds omit the hero ticker and checked time", async () => {
    const output = join(scratch, "offline");
    await build(root, "", output);
    const home = readFileSync(join(output, "index.html"), "utf8");
    expect(home).not.toContain('class="hero-latest"');
    expect(home).not.toContain("last checked");
    expect(home).toContain("Live activity isn’t part of this build");
    expect(home).not.toContain("{{");
  });
});
