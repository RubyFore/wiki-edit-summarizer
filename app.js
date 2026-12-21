// Listens to the Wikimedia stream of edits. tally.js counts English Wikipedia article
// edits from it, and this file shows the most active wikis over the last 2 minutes.
// Open index.html in a browser to run it; no server is needed.

"use strict";

// 1. Settings
const STREAM_URL = "https://stream.wikimedia.org/v2/stream/recentchange";
const NAMES_URL =
  "https://meta.wikimedia.org/w/api.php?action=query&meta=allmessages" +
  "&amprefix=project-localized-name-&amlang=en&format=json&formatversion=2&origin=*";
const REFRESH_MS = 2000;
const RETRY_MS = 5000;
const ACTIVITY_MS = 120_000; // time span of the big number and the bar chart
const MAX_BARS = 10;

const $ = (id) => document.getElementById(id);

// 2. State
let source = null; // the EventSource
let failedAt = 0;
let connectionProblem = false;
const seen = new Map(); // event id -> time received, to skip repeats
let arrivals = []; // {time, wiki} for each edit received, newest last
let activitySince = null; // when the page started counting
let wikiNames = new Map(); // enwiki -> English Wikipedia

// 3. The stream
function connect() {
  source?.close();
  const current = new EventSource(STREAM_URL);
  source = current;
  activitySince ??= Date.now();
  tallySince = null;
  current.addEventListener("open", () => {
    connectionProblem = false;
    loadRecentEdits(current);
  });
  current.addEventListener("message", (event) => store(event.data));
  current.addEventListener("error", () => {
    // The browser reconnects by itself unless it has closed the connection;
    // refresh() handles that case.
    failedAt = Date.now();
    connectionProblem = true;
    renderActivity();
  });
}

function store(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }
  const id = data?.meta?.id;
  if (!id || seen.has(id)) return;
  const now = Date.now();
  seen.set(id, now);
  arrivals.push({ time: now, wiki: data.wiki });
  tallyEvent(data);
}

// 4. Wiki names, such as English Wikipedia for enwiki
const wikiLabel = (name) => wikiNames.get(name) ?? name;

async function loadWikiNames() {
  try {
    const response = await fetch(NAMES_URL);
    const { query } = await response.json();
    wikiNames = new Map(
      query.allmessages
        .filter((message) => message.content)
        .map((message) => [message.name.replace("project-localized-name-", ""), message.content])
    );
  } catch (error) {
    console.warn("Wiki names could not be loaded; showing codes such as enwiki.", error);
    return;
  }
  renderActivity();
}

// 5. Helpers for tally.js
function link(url) {
  const a = document.createElement("a");
  a.href = url;
  a.textContent = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function cell(tag, content) {
  const element = document.createElement(tag);
  element.dir = "auto"; // displays right-to-left languages correctly
  element.append(...content);
  return element;
}

// 6. The most active wikis over the last 2 minutes
function activitySnapshot() {
  const end = Date.now();
  arrivals = arrivals.filter((arrival) => arrival.time >= end - ACTIVITY_MS);
  for (const [id, time] of seen) {
    if (time >= end - ACTIVITY_MS) break;
    seen.delete(id);
  }
  const counts = new Map();
  for (const { wiki } of arrivals) counts.set(wiki, (counts.get(wiki) ?? 0) + 1);
  return { start: Math.max(activitySince ?? end, end - ACTIVITY_MS), end, total: arrivals.length, counts };
}

function renderActivity() {
  const activity = activitySnapshot();
  const full = activity.end - activity.start >= ACTIVITY_MS - REFRESH_MS;
  $("activity-number").textContent = number(activity.total);
  $("activity-period").textContent = connectionProblem
    ? "The connection to Wikimedia was lost. Reconnecting..."
    : full
      ? "In the last 2 minutes."
      : `Since ${clock(activity.start)}, when this page connected. This becomes the last 2 minutes once it has been open that long.`;
  if (window.Plotly) drawWikisChart(activity.counts);
  else $("activity-chart").hidden = true;
}

const css = getComputedStyle(document.documentElement);
const color = (name) => css.getPropertyValue(name).trim();

function drawWikisChart(counts) {
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_BARS);
  const trace = {
    type: "bar",
    orientation: "h",
    x: top.map(([, count]) => count),
    y: top.map(([name]) => wikiLabel(name)),
    text: top.map(([, count]) => count.toLocaleString("en")),
    textposition: "outside",
    cliponaxis: false,
    marker: { color: color("--series"), cornerradius: 4 },
    hovertemplate: "%{y}: %{x:,} edits<extra></extra>",
  };
  const layout = {
    // The same fonts as style.css, which follows Wikipedia
    font: { family: color("--font-sans"), size: 13, color: color("--text-muted") },
    hoverlabel: { bgcolor: "#fff", bordercolor: color("--border"), font: { color: color("--text") } },
    showlegend: false,
    dragmode: false,
    bargap: 0.35,
    margin: { l: 8, r: 48, t: 16, b: 16 },
    xaxis: { visible: false, rangemode: "tozero", fixedrange: true },
    yaxis: { type: "category", autorange: "reversed", automargin: true, ticksuffix: "  ", fixedrange: true },
  };
  Plotly.react("activity-chart", [trace], layout, { responsive: true, displayModeBar: false });
}

// 7. Timer: runs every 2 seconds while the page is open
function refresh() {
  if (source.readyState === EventSource.CLOSED && Date.now() - failedAt >= RETRY_MS) connect();
  renderActivity();
  refreshTally();
}

connect();
loadWikiNames();
renderActivity();
setInterval(refresh, REFRESH_MS);
