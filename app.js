// Wikimedia live cache: keeps the last 10 seconds of Wikimedia edits in memory.
// Open index.html in a browser to run it; no server is needed. tally.js adds the
// 10-minute tally of English Wikipedia articles.

"use strict";

// 1. Settings
const STREAM_URL = "https://stream.wikimedia.org/v2/stream/recentchange";
const NAMES_URL =
  "https://meta.wikimedia.org/w/api.php?action=query&meta=allmessages" +
  "&amprefix=project-localized-name-&amlang=en&format=json&formatversion=2&origin=*";
const CACHE_MAX_SIZE = 50000;
const CACHE_TTL_MS = 10_000;
const REFRESH_MS = 2000;
const RETRY_MS = 5000;
const HISTORY_MS = 120_000; // time span of the line chart
const MAX_ROWS = 50; // newest edits shown in the table
const MAX_BARS = 10;
const ALL_WIKIS = "all";
// Table columns shown first; "edit" is the readable text from describeEdit().
// Every other field in the stream follows, in the order it first appears.
const FIRST_COLUMNS = ["wiki", "title", "edit", "user", "type", "timestamp"];
const NESTED_FIELDS = ["meta", "length", "revision"]; // split up, e.g. length.old

const $ = (id) => document.getElementById(id);

// 2. State
const cache = new Map(); // event id -> {data, time}, oldest first
const wikis = new Map(); // every wiki seen so far -> the <span> with its label
const columns = new Set(FIRST_COLUMNS); // grows as new fields appear
let wikiNames = new Map(); // enwiki -> English Wikipedia
let history = []; // {time, total, counts per wiki}, one entry per refresh
let frozen = null; // {items, history, tally} while the display is paused
let source = null; // the EventSource; null when stopped
let failedAt = 0;
let choice = "1";
let wiki = ALL_WIKIS;

// 3. The stream
function connect() {
  source?.close();
  const current = new EventSource(STREAM_URL);
  source = current;
  tallySince = null;
  setStatus("Connecting...");
  current.addEventListener("open", () => {
    setStatus("Connected");
    loadRecentEdits(current);
  });
  current.addEventListener("message", (event) => store(event.data));
  current.addEventListener("error", () => {
    // The browser reconnects by itself unless it has closed the connection;
    // refresh() handles that case.
    failedAt = Date.now();
    setStatus("Connection problem, retrying...");
  });
}

function disconnect() {
  source?.close();
  source = null;
  frozen = null;
  cache.clear();
  history = [];
  clearTally();
  setStatus("Stopped");
}

function store(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }
  const id = data?.meta?.id;
  if (!id) return;
  cache.delete(id); // a repeated event moves to the newest position
  cache.set(id, { data, time: Date.now() });
  removeExpired();
  Object.keys(flatten(data)).forEach((field) => columns.add(field));
  if (data.wiki && !wikis.has(data.wiki)) addWikiButton(data.wiki);
  tallyEvent(data);
}

function removeExpired() {
  const oldest = Date.now() - CACHE_TTL_MS;
  for (const [id, entry] of cache) {
    if (entry.time > oldest && cache.size <= CACHE_MAX_SIZE) break;
    cache.delete(id);
  }
}

// {"length": {"old": 1}} becomes {"length.old": 1}; other fields are kept
function flatten(data) {
  const flat = {};
  for (const [field, value] of Object.entries(data)) {
    if (!NESTED_FIELDS.includes(field)) {
      flat[field] = value;
    } else if (value !== null && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) flat[`${field}.${key}`] = inner;
    }
  }
  return flat;
}

// 4. Wiki names and radio buttons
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
  for (const [name, span] of wikis) span.textContent = wikiLabel(name);
  render();
}

function addWikiButton(name) {
  const input = document.createElement("input");
  input.type = "radio";
  input.name = "wiki";
  input.value = name;
  const span = document.createElement("span");
  span.textContent = wikiLabel(name);
  const label = document.createElement("label");
  label.append(input, " ", span);
  $("wiki-options").append(label);
  wikis.set(name, span);
}

// 5. Text for the table
// The stream has no changed text, so this is the editor's summary, else the log
// entry, else the change in page size.
function describeEdit(item) {
  // DOMParser documents are inert: scripts don't run and images don't load
  const summaryPage = new DOMParser().parseFromString(item.parsedcomment ?? "", "text/html");
  let summary = summaryPage.body.textContent;
  if (!summary.trim()) {
    // Log entries use wiki links: [[Page|label]] -> label, [[Page]] -> Page
    summary = (item.log_action_comment ?? "").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1");
  }
  summary = summary.replaceAll("\u200e", "").replace(/\s+/g, " ").trim();
  if (summary) return summary;
  if (item.length?.new !== undefined) {
    const change = item.length.new - (item.length.old ?? 0);
    const sign = change < 0 ? "-" : "+";
    return `(no edit summary, ${sign}${Math.abs(change).toLocaleString("en")} bytes)`;
  }
  return "(no edit summary)";
}

function cellText(value) {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function link(url) {
  const a = document.createElement("a");
  a.href = url;
  a.textContent = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

// Split text into plain strings and links for its http(s) addresses
function linkify(text) {
  if (/^https?:\/\/\S+$/.test(text)) return [link(text)];
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'[\]{}|\\^`]+/g)) {
    // Leave out punctuation that belongs to the sentence, not the address
    let url = match[0].replace(/[.,;:!?]+$/, "");
    if (url.endsWith(")") && !url.includes("(")) url = url.replace(/[).,;:!?]+$/, "");
    parts.push(text.slice(end, match.index), link(url));
    end = match.index + url.length;
  }
  return [...parts, text.slice(end)];
}

// 6. Drawing the page
function setStatus(text) {
  $("status").textContent = `Stream: ${text}${frozen ? " (display paused)" : ""}`;
  $("status").dataset.state = text;
}

function showMessage(text) {
  $("message").textContent = text;
  $("message").hidden = !text;
}

function render() {
  $("pause").textContent = frozen ? "Resume" : "Pause";
  $("pause").disabled = !source;
  setStatus($("status").dataset.state);
  $("size-view").hidden = choice !== "1";
  $("read-view").hidden = choice !== "2";
  showMessage(choice === "3" ? "Disconnected. Choose 1 or 2 to reconnect." : "");
  if (choice === "3") return;

  const all = frozen?.items ?? [...cache.values()].map((entry) => entry.data);
  const items = wiki === ALL_WIKIS ? all : all.filter((item) => item.wiki === wiki);
  if (choice === "1") renderSize(items);
  else renderTable(items);
}

function renderSize(items) {
  $("count-number").textContent = items.length.toLocaleString("en");
  $("count-source").textContent = wiki === ALL_WIKIS ? "" : ` from ${wikiLabel(wiki)}`;
  $("wikis-figure").hidden = wiki !== ALL_WIKIS;
  if (!window.Plotly) {
    $("chart-error").hidden = false;
    $("charts").hidden = true;
    return;
  }
  drawSizeChart(frozen?.history ?? history);
  if (wiki === ALL_WIKIS) drawWikisChart(items);
}

function countByWiki(items) {
  const counts = new Map();
  for (const item of items) counts.set(item.wiki, (counts.get(item.wiki) ?? 0) + 1);
  return counts;
}

const css = getComputedStyle(document.documentElement);
const color = (name) => css.getPropertyValue(name).trim();
const CHART_CONFIG = { responsive: true, displayModeBar: false };
const CHART_LAYOUT = {
  font: { family: "system-ui, sans-serif", size: 13, color: color("--text-muted") },
  hoverlabel: { bgcolor: "#fff", bordercolor: color("--border"), font: { color: color("--text") } },
  showlegend: false,
  dragmode: false,
};

function drawSizeChart(samples) {
  const end = samples.at(-1)?.time ?? Date.now();
  const trace = {
    type: "scatter",
    mode: samples.length > 1 ? "lines" : "markers",
    x: samples.map((sample) => new Date(sample.time)),
    y: samples.map((s) => (wiki === ALL_WIKIS ? s.total : s.counts.get(wiki) ?? 0)),
    line: { color: color("--series"), width: 2 },
    marker: { color: color("--series"), size: 8 },
    hovertemplate: "%{y:,} items<br>%{x|%H:%M:%S}<extra></extra>",
  };
  const layout = {
    ...CHART_LAYOUT,
    hovermode: "x",
    margin: { l: 56, r: 24, t: 16, b: 40 },
    xaxis: {
      type: "date",
      range: [new Date(end - HISTORY_MS), new Date(end)],
      tickformat: "%H:%M:%S",
      nticks: 5,
      showgrid: false,
      linecolor: color("--border"),
      showspikes: true,
      spikemode: "across",
      spikethickness: 1,
      spikedash: "solid",
      spikecolor: color("--border"),
    },
    yaxis: {
      rangemode: "tozero",
      range: trace.y.some(Boolean) ? undefined : [0, 5],
      tickformat: ",d",
      nticks: 6,
      gridcolor: color("--grid"),
      zeroline: false,
    },
  };
  Plotly.react("size-chart", [trace], layout, CHART_CONFIG);
}

function drawWikisChart(items) {
  const top = [...countByWiki(items)].sort((a, b) => b[1] - a[1]).slice(0, MAX_BARS);
  const trace = {
    type: "bar",
    orientation: "h",
    x: top.map(([, count]) => count),
    y: top.map(([name]) => wikiLabel(name)),
    text: top.map(([, count]) => count.toLocaleString("en")),
    textposition: "outside",
    cliponaxis: false,
    marker: { color: color("--series"), cornerradius: 4 },
    hovertemplate: "%{y}: %{x:,} items<extra></extra>",
  };
  const layout = {
    ...CHART_LAYOUT,
    bargap: 0.35,
    margin: { l: 8, r: 48, t: 16, b: 16 },
    xaxis: { visible: false, rangemode: "tozero", fixedrange: true },
    yaxis: { type: "category", autorange: "reversed", automargin: true, ticksuffix: "  ", fixedrange: true },
  };
  Plotly.react("wikis-chart", [trace], layout, CHART_CONFIG);
}

function renderTable(items) {
  const newest = items.slice(-MAX_ROWS).reverse();
  $("table-scroll").hidden = !newest.length;
  if (newest.length) {
    $("table-summary").textContent =
      `Showing the newest ${newest.length} of ${items.length.toLocaleString("en")} edits.`;
  } else if (wiki === ALL_WIKIS) {
    $("table-summary").textContent = "The cache is empty.";
  } else {
    $("table-summary").textContent =
      `No ${wikiLabel(wiki)} edits in the last ${CACHE_TTL_MS / 1000} seconds.`;
  }

  const body = $("table-body");
  if ($("table-head").childElementCount !== columns.size) {
    $("table-head").replaceChildren(...[...columns].map((column) => cell("th", [column])));
    body.replaceChildren(); // the rows need the new columns too
  }

  // Keep the rows that are still shown, so links keep focus and text stays selected
  const ids = new Set(newest.map((item) => item.meta.id));
  const rows = new Map();
  for (const row of [...body.rows]) {
    if (ids.has(row.dataset.id)) rows.set(row.dataset.id, row);
    else row.remove();
  }
  let next = body.firstElementChild;
  for (const item of newest) {
    const row = rows.get(item.meta.id) ?? tableRow(item);
    if (row === next) next = next.nextElementSibling;
    else body.insertBefore(row, next);
  }
}

function tableRow(item) {
  const fields = { ...flatten(item), edit: describeEdit(item) };
  const row = document.createElement("tr");
  row.dataset.id = item.meta.id;
  for (const column of columns) row.append(cell("td", linkify(cellText(fields[column]))));
  return row;
}

function cell(tag, content) {
  const element = document.createElement(tag);
  element.dir = "auto"; // displays right-to-left languages correctly
  element.append(...content);
  return element;
}

// 7. Timer: runs every 2 seconds while the page is open
function refresh() {
  if (!source) return;
  if (source.readyState === EventSource.CLOSED && Date.now() - failedAt >= RETRY_MS) connect();
  removeExpired();
  const items = [...cache.values()].map((entry) => entry.data);
  const time = Date.now();
  history.push({ time, total: items.length, counts: countByWiki(items) });
  history = history.filter((sample) => sample.time >= time - HISTORY_MS);
  if (frozen) return; // a paused page is left alone
  render();
  refreshTally();
}

// 8. DOM event listeners
$("choices").addEventListener("change", (event) => {
  choice = event.target.value;
  if (choice === "3") disconnect();
  else if (!source) connect();
  render();
  renderTally();
});

// One listener on the group also covers radio buttons that are added later
$("wikis").addEventListener("change", (event) => {
  wiki = event.target.value;
  render();
});

$("pause").addEventListener("click", () => {
  if (frozen) {
    frozen = null;
  } else {
    removeExpired();
    frozen = {
      items: [...cache.values()].map((entry) => entry.data),
      history: [...history],
      tally: tallySnapshot(),
    };
  }
  render();
  renderTally();
});

$("controls").addEventListener("submit", (event) => event.preventDefault());

connect();
loadWikiNames();
render();
setInterval(refresh, REFRESH_MS);
