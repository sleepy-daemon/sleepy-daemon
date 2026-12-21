#!/usr/bin/env node
// Generates the animated, theme-aware stat cards used in README.md.
//
//   assets/stats-{dark,light}.svg       activity numbers + streaks
//   assets/languages-{dark,light}.svg   most used languages
//
// Runs in CI (.github/workflows/stats.yml). No dependencies, Node 20+.
//
// Env:
//   GH_TOKEN        token for the GitHub GraphQL API (required)
//                   Use a PAT with `repo` + `read:user` (secret PROFILE_TOKEN)
//                   to include private repos and private contributions.
//                   The default GITHUB_TOKEN only sees public data.
//   PROFILE_USER    account to report on (default: sleepy-daemon)
//   OUT_DIR         output folder (default: assets)
//   EXCLUDE_LANGS   comma-separated languages to hide
//
// Flags:
//   --fixture       render with made-up sample data, for visual testing only

import { mkdir, writeFile } from 'node:fs/promises';

const USER = process.env.PROFILE_USER || 'sleepy-daemon';
const OUT = process.env.OUT_DIR || 'assets';
const EXCLUDE = new Set(
  (process.env.EXCLUDE_LANGS || 'HTML,CSS,SCSS,MDX,Dockerfile,Makefile')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

const THEMES = {
  dark: { fg: '#e6edf3', muted: '#8b949e', line: '#30363d', accent: '#3fb950' },
  light: { fg: '#1f2328', muted: '#656d76', line: '#d0d7de', accent: '#1a7f37' },
};
const FONT = "ui-monospace,SFMono-Regular,'JetBrains Mono',Menlo,Consolas,monospace";

// ---------------------------------------------------------------- data ----

const QUERY = `
query($login: String!, $from: DateTime!) {
  user(login: $login) {
    repositories(ownerAffiliations: OWNER, isFork: false, first: 100) {
      totalCount
      nodes {
        stargazerCount
        languages(first: 12, orderBy: {field: SIZE, direction: DESC}) {
          edges { size node { name } }
        }
      }
    }
    pullRequests { totalCount }
    issues { totalCount }
    contributionsCollection(from: $from) {
      totalCommitContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

async function fetchData() {
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error('GH_TOKEN is not set');

  const from = new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString();
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'profile-stats-generator',
    },
    body: JSON.stringify({ query: QUERY, variables: { login: USER, from } }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors?.length) throw new Error(`GraphQL: ${json.errors.map((e) => e.message).join('; ')}`);
  const u = json.data?.user;
  if (!u) throw new Error(`User "${USER}" not found`);

  const repos = u.repositories.nodes;
  const langBytes = new Map();
  for (const r of repos) {
    for (const e of r.languages.edges) {
      if (EXCLUDE.has(e.node.name)) continue;
      langBytes.set(e.node.name, (langBytes.get(e.node.name) || 0) + e.size);
    }
  }
  const total = [...langBytes.values()].reduce((a, b) => a + b, 0) || 1;
  const languages = [...langBytes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, bytes]) => ({ name, pct: (bytes / total) * 100 }));

  const cc = u.contributionsCollection;
  const days = cc.contributionCalendar.weeks.flatMap((w) => w.contributionDays);

  return {
    commits: cc.totalCommitContributions + cc.restrictedContributionsCount,
    prs: u.pullRequests.totalCount,
    issues: u.issues.totalCount,
    stars: repos.reduce((n, r) => n + r.stargazerCount, 0),
    repos: u.repositories.totalCount,
    contributions: cc.contributionCalendar.totalContributions,
    ...streaks(days),
    languages,
  };
}

function streaks(days) {
  days = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));
  let longest = 0;
  let run = 0;
  for (const d of days) {
    run = d.contributionCount > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  // Current streak: walk back from today; today may still be empty.
  let current = 0;
  let i = days.length - 1;
  if (i >= 0 && days[i].contributionCount === 0) i--;
  for (; i >= 0 && days[i].contributionCount > 0; i--) current++;
  return { currentStreak: current, longestStreak: longest };
}

const FIXTURE = {
  commits: 1234,
  prs: 56,
  issues: 12,
  stars: 78,
  repos: 34,
  contributions: 1500,
  currentStreak: 12,
  longestStreak: 47,
  languages: [
    { name: 'TypeScript', pct: 71.4 },
    { name: 'JavaScript', pct: 9.8 },
    { name: 'Dart', pct: 7.1 },
    { name: 'Kotlin', pct: 5.2 },
    { name: 'PHP', pct: 3.9 },
    { name: 'Java', pct: 2.6 },
  ],
};

// ------------------------------------------------------------ rendering ----

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const fmt = (n) => (n >= 10000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : n.toLocaleString('en-US'));

const fade = (begin, dur = 0.5) =>
  `<animate attributeName="opacity" values="0;1" dur="${dur}s" begin="${begin}s" fill="freeze"/>`;

function frame(t, w, h, label) {
  return `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="10" fill="none" stroke="${t.line}"/>
<rect x="0" y="0" width="120" height="2" rx="1" fill="${t.accent}" opacity="0.9">
  <animate attributeName="x" values="-120;${w}" dur="5s" repeatCount="indefinite"/>
</rect>
<text x="32" y="38" class="eyebrow" opacity="0">${esc(label)}${fade(0)}</text>`;
}

const baseStyle = (t) => `<style>
  text { font-family: ${FONT}; }
  .eyebrow { font-size: 11px; letter-spacing: 2.5px; fill: ${t.muted}; }
  .label { font-size: 11px; letter-spacing: 1.5px; fill: ${t.muted}; }
  .value { font-size: 28px; font-weight: 600; fill: ${t.fg}; }
  .unit  { font-size: 12px; fill: ${t.muted}; }
  .lang  { font-size: 13px; fill: ${t.fg}; }
  .pct   { font-size: 13px; fill: ${t.muted}; }
</style>`;

function statsSvg(t, d) {
  const W = 840;
  const H = 214;
  const metrics = [
    ['COMMITS', fmt(d.commits), 'past year'],
    ['PULL REQUESTS', fmt(d.prs), 'all time'],
    ['ISSUES', fmt(d.issues), 'all time'],
    ['STARS EARNED', fmt(d.stars), 'all repos'],
    ['CURRENT STREAK', fmt(d.currentStreak), d.currentStreak === 1 ? 'day' : 'days'],
    ['LONGEST STREAK', fmt(d.longestStreak), 'days, past year'],
    ['CONTRIBUTIONS', fmt(d.contributions), 'past year'],
    ['REPOSITORIES', fmt(d.repos), 'owned'],
  ];
  const colW = (W - 64) / 4;
  const cells = metrics
    .map(([label, value, unit], i) => {
      const x = 32 + (i % 4) * colW;
      const y = 70 + Math.floor(i / 4) * 74;
      const begin = (0.15 + i * 0.09).toFixed(2);
      return `<g opacity="0" transform="translate(${x.toFixed(1)},${y})">${fade(begin)}
  <text y="0" class="label">${label}</text>
  <text y="30" class="value">${esc(value)}</text>
  <text y="48" class="unit">${esc(unit)}</text>
</g>`;
    })
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="GitHub activity for ${esc(USER)}">
${baseStyle(t)}
${frame(t, W, H, 'GITHUB ACTIVITY')}
${cells}
</svg>
`;
}

function languagesSvg(t, d) {
  const W = 840;
  const langs = d.languages;
  const rows = Math.ceil(langs.length / 3);
  const H = 96 + rows * 30;
  const barX = 32;
  const barW = W - 64;
  const opac = [1, 0.8, 0.62, 0.48, 0.36, 0.26];
  const sum = langs.reduce((n, l) => n + l.pct, 0) || 1;

  let x = barX;
  const segs = langs
    .map((l, i) => {
      const w = (l.pct / sum) * barW;
      const seg = `<rect x="${x.toFixed(2)}" y="54" width="${Math.max(w - 2, 1).toFixed(2)}" height="10" fill="${t.accent}" opacity="${opac[i] ?? 0.2}"/>`;
      x += w;
      return seg;
    })
    .join('\n    ');

  const colW = barW / 3;
  const legend = langs
    .map((l, i) => {
      const lx = barX + (i % 3) * colW;
      const ly = 98 + Math.floor(i / 3) * 30;
      const begin = (0.9 + i * 0.1).toFixed(2);
      return `<g opacity="0" transform="translate(${lx.toFixed(1)},${ly})">${fade(begin)}
  <circle cx="4" cy="-4" r="4" fill="${t.accent}" opacity="${opac[i] ?? 0.2}"/>
  <text x="16" class="lang">${esc(l.name)}</text>
  <text x="${(colW - 24).toFixed(0)}" text-anchor="end" class="pct">${l.pct.toFixed(1)}%</text>
</g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Most used languages: ${esc(langs.map((l) => `${l.name} ${l.pct.toFixed(0)}%`).join(', '))}">
${baseStyle(t)}
<defs>
  <clipPath id="bar"><rect x="${barX}" y="54" width="0" height="10" rx="5">
    <animate attributeName="width" values="0;${barW}" dur="1.1s" begin="0.3s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines="0.2 0.7 0.2 1"/>
  </rect></clipPath>
</defs>
${frame(t, W, H, 'MOST USED LANGUAGES')}
<g clip-path="url(#bar)">
    ${segs}
</g>
${legend}
</svg>
`;
}

// ----------------------------------------------------------------- main ----

async function main() {
  const fixture = process.argv.includes('--fixture');
  const data = fixture ? FIXTURE : await fetchData();
  await mkdir(OUT, { recursive: true });
  for (const [mode, t] of Object.entries(THEMES)) {
    await writeFile(`${OUT}/stats-${mode}.svg`, statsSvg(t, data));
    await writeFile(`${OUT}/languages-${mode}.svg`, languagesSvg(t, data));
  }
  console.log(`wrote stat cards to ${OUT}/ ${fixture ? '(FIXTURE DATA, do not commit)' : `for ${USER}`}`);
  if (!fixture) console.log(JSON.stringify({ ...data, languages: data.languages.map((l) => l.name) }));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
