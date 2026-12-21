// Tallies English Wikipedia article edits from the last 2 minutes, by type and by
// article. app.js calls these functions; load this file before it.

"use strict";

const TALLY_WIKI = "enwiki";
const TALLY_MS = 120_000;
const TALLY_REFRESH_MS = 10_000;
const MAX_ARTICLES = 15;
const ARTICLE_URL = "https://en.wikipedia.org/wiki/";
const RECENT_URL =
  "https://en.wikipedia.org/w/api.php?action=query&list=recentchanges&rcnamespace=0" +
  "&rctype=edit%7Cnew&rcprop=title%7Cids%7Csizes%7Cparsedcomment%7Cuser%7Ctimestamp%7Cflags" +
  "&rclimit=max&format=json&formatversion=2&origin=*";

const NEW_ARTICLE = { name: "New articles", about: "Pages created, including redirects" };
const OTHER = { name: "Other", about: "The note doesn't match any type here" };
const NOT_STATED = { name: "Not stated", about: "No note, or only the name of the section edited" };
// The first type whose words appear in the editor's note is used, so order matters
const EDIT_TYPES = [
  {
    name: "Undoing edits",
    about: "Removing someone's earlier change, such as vandalism",
    words: /\b(undid|undo|undone|undoing|revert\w*|rv|rvv|rvt|rollback|rolled back|restor\w+)\b/i,
  },
  {
    name: "Sources",
    about: "Adding or repairing references and citations",
    words: /\b(refs?|references?|referenc(ed|ing)|reflinks?|cit(e|es|ed|ing|ations?)|cn|sources?|sourced|sourcing|doi|isbn|bare urls?|dead links?|archive[ds]?|archiving)\b/i,
  },
  {
    name: "Copy editing",
    about: "Fixing spelling, grammar, wording and formatting",
    words: /\b(copy ?-?edit\w*|ce|c\/e|c\.e|style|whitespace|re-?org\w*|re-?arrang\w*|typos?|gramm\w+|punct\w*|commas?|spell\w*|misspell\w*|sp|spac(e|es|ing)|format\w*|reformat\w*|fmt|clean(ed|ing)? ?-?up|cleanup|tid(y|ied|ying)|capitali[sz]\w*|caps|reword\w*|wording|rephras\w*|phrasing|prose|mos|italic\w*|tense|date formats?)\b/i,
  },
  {
    name: "Links and page setup",
    about: "Links between pages, categories, images, infoboxes and templates",
    words: /\b(wiki-?links?|links?|linked|linking|unlink\w*|delink\w*|wl|dab|disambig\w*|redirect\w*|categor\w*|cats?|recat\w*|rcats?|hotcat|templates?|infobox\w*|navbox\w*|short desc\w*|shortdesc|tags?|tagged|stubs?|hatnotes?|images?|photos?|pictures?|files?|captions?|duplicate template arguments)\b/i,
  },
  {
    name: "Content",
    about: "Adding, updating or removing information",
    words: /\b(add\w*|\+|updat\w*|expand\w*|expansion|remov\w*|rm|delet\w*|trim\w*|chang\w*|revis\w*|rewr\w*|correct\w*|fix\w*|creat\w*|replac\w*|includ\w*|insert\w*|mention\w*|clarif\w*|mov(e|ed|ing)|merg\w*|edited|improv\w*|new|more|details?|info|information|stats?|results?)\b/i,
  },
];

const articleEdits = new Map(); // revision number -> edit
let tallySince = null; // every edit from this time on is known; null while loading
let tallyDrawnAt = 0;

// 1. Collecting the edits
// The editor's note as plain text, without the name of the section edited: section
// names say where the edit was, not what it did
function readNote(parsedcomment) {
  const page = new DOMParser().parseFromString(parsedcomment ?? "", "text/html");
  page.querySelectorAll(".autocomment").forEach((section) => section.remove());
  const note = page.body.textContent.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}+]/u.test(note) ? note.slice(0, 150) : "";
}

function typeOfEdit(note, isNew) {
  if (isNew) return NEW_ARTICLE;
  if (!note) return NOT_STATED;
  return EDIT_TYPES.find((type) => type.words.test(note)) ?? OTHER;
}

function addArticleEdit(id, edit) {
  if (!articleEdits.has(id)) articleEdits.set(id, edit);
}

// An event from the live stream
function tallyEvent(data) {
  const isNew = data.type === "new";
  if (data.wiki !== TALLY_WIKI || data.namespace !== 0 || !(isNew || data.type === "edit")) return;
  const note = readNote(data.parsedcomment);
  addArticleEdit(data.revision.new, {
    title: data.title,
    user: data.user,
    bot: data.bot,
    time: data.timestamp * 1000,
    change: (data.length?.new ?? 0) - (data.length?.old ?? 0),
    note,
    type: typeOfEdit(note, isNew),
  });
}

// The stream only has new edits, so ask Wikipedia for the 2 minutes before connecting
async function loadRecentEdits(connection) {
  const connectedAt = Date.now();
  let since = connectedAt - TALLY_MS;
  const edits = [];
  try {
    let next = { rcend: new Date(since).toISOString() };
    while (next) {
      const url = `${RECENT_URL}&${new URLSearchParams(next)}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      const result = await response.json();
      edits.push(...result.query.recentchanges);
      next = result.continue && { rcend: next.rcend, ...result.continue };
    }
  } catch (error) {
    console.warn("Earlier edits could not be loaded; the tally starts from now.", error);
    // Stream edits carry Wikipedia's timestamp, in whole seconds and usually a moment
    // old, so start a little before connecting to keep the first ones
    since = tallySince ?? connectedAt - 5000;
  }
  if (source !== connection) return; // disconnected in the meantime
  for (const edit of edits) {
    const note = readNote(edit.parsedcomment);
    addArticleEdit(edit.revid, {
      title: edit.title,
      user: edit.user,
      bot: edit.bot,
      time: Date.parse(edit.timestamp),
      change: edit.newlen - edit.oldlen,
      note,
      type: typeOfEdit(note, edit.type === "new"),
    });
  }
  tallySince = since;
  renderTally();
}

function clearTally() {
  articleEdits.clear();
  tallySince = null;
}

// The edits in the last 2 minutes, and the period they cover
function tallySnapshot() {
  const end = Date.now();
  for (const [id, edit] of articleEdits) {
    if (edit.time < end - TALLY_MS) articleEdits.delete(id);
  }
  if (tallySince === null) return null;
  const start = Math.max(tallySince, end - TALLY_MS);
  return { start, end, edits: [...articleEdits.values()].filter((edit) => edit.time >= start) };
}

// 2. Counting and wording
const number = (value) => value.toLocaleString("en");
const plural = (count, word) => `${number(count)} ${word}${count === 1 ? "" : "s"}`;
const signed = (value) => (value > 0 ? "+" : value < 0 ? "\u2212" : "") + number(Math.abs(value));

function share(part, whole) {
  const percent = (100 * part) / whole;
  return percent > 0 && percent < 1 ? "under 1%" : `${Math.round(percent)}%`;
}

function clock(time) {
  return new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function countByType(edits) {
  const counts = new Map();
  for (const { type } of edits) counts.set(type, (counts.get(type) ?? 0) + 1);
  // Most common first; the two that say little go last
  const last = (type) => (type === NOT_STATED ? 2 : type === OTHER ? 1 : 0);
  return [...counts].sort((a, b) => last(a[0]) - last(b[0]) || b[1] - a[1]);
}

function groupByArticle(edits) {
  const articles = new Map();
  for (const edit of edits) {
    const article = articles.get(edit.title) ?? { title: edit.title, edits: [], change: 0 };
    article.edits.push(edit);
    article.change += edit.change;
    articles.set(edit.title, article);
  }
  return [...articles.values()].sort(
    (a, b) => b.edits.length - a.edits.length || Math.abs(b.change) - Math.abs(a.change)
  );
}

const editorCount = (edits) => new Set(edits.map((edit) => edit.user)).size;

function overviewText({ start, end, edits }, articles) {
  const minutes = (end - start) / 60_000;
  const bots = edits.filter((edit) => edit.bot).length;
  const change = edits.reduce((sum, edit) => sum + edit.change, 0);
  const sentences = [
    `Between ${clock(start)} and ${clock(end)}, ${plural(editorCount(edits), "editor")} made ` +
      `${plural(edits.length, "edit")} to ${plural(articles.length, "English Wikipedia article")}` +
      (minutes >= 2 && edits.length / minutes >= 1
        ? `, about ${number(Math.round(edits.length / minutes))} a minute.`
        : "."),
    bots ? `Bots made ${number(bots)} of them.` : "None of them were made by bots.",
  ];
  if (change) {
    sentences.push(
      `Overall, the articles ${change > 0 ? "grew" : "shrank"} by ${plural(Math.abs(change), "byte")}; ` +
        "one byte is about one letter."
    );
  }
  return sentences.join(" ");
}

function typesText(edits, types) {
  const known = types.filter(([type]) => type !== NOT_STATED && type !== OTHER);
  const notStated = types.find(([type]) => type === NOT_STATED)?.[1] ?? 0;
  const sentences = [];
  if (known.length) {
    const [type, count] = known[0];
    sentences.push(
      `The most common type was ${type.name.toLowerCase()}, with ${plural(count, "edit")} ` +
        `(${share(count, edits.length)}).`
    );
  }
  if (notStated) {
    sentences.push(
      `For ${number(notStated)} (${share(notStated, edits.length)}), the editor didn't say what they changed.`
    );
  }
  sentences.push("Types are worked out from words in each editor's note, so some will be wrong.");
  return sentences.join(" ");
}

function articlesText(articles) {
  const repeated = articles.filter((article) => article.edits.length > 1).length;
  if (!repeated) return "No article was edited more than once. The largest changes are listed first.";
  const [top, second] = articles;
  const tied = second?.edits.length === top.edits.length;
  return (
    `Most articles are edited only once in 2 minutes; ${number(repeated)} of these ${number(articles.length)} ` +
    `${repeated === 1 ? "was" : "were"} edited more than once. ` +
    `${tied ? "One of the busiest" : "The busiest"} was ${top.title}, with ${plural(top.edits.length, "edit")} ` +
    `by ${plural(editorCount(top.edits), "editor")}. Where counts are equal, larger changes come first.`
  );
}

// 3. Drawing
function tallyRow(cells) {
  const row = document.createElement("tr");
  for (const content of cells) row.append(cell("td", [content]));
  return row;
}

function articleLink(title) {
  const a = link(ARTICLE_URL + encodeURIComponent(title.replaceAll(" ", "_")).replaceAll("%2F", "/"));
  a.textContent = title;
  return a;
}

function showTallyNotice(text) {
  $("tally-notice").textContent = text;
  $("tally-notice").hidden = !text;
  // The most active wikis come from the live stream, so they stay visible
  $("tally-columns").hidden = Boolean(text);
  $("articles").hidden = Boolean(text);
  $("tally-footnote").hidden = Boolean(text);
}

function renderTally() {
  tallyDrawnAt = Date.now();
  const tally = tallySnapshot();
  if (!tally) {
    showTallyNotice("Loading the last 2 minutes of edits...");
    return;
  }
  if (!tally.edits.length) {
    showTallyNotice(`No article edits have arrived since ${clock(tally.start)}.`);
    return;
  }
  showTallyNotice("");

  const { edits, start, end } = tally;
  const articles = groupByArticle(edits);
  const types = countByType(edits);
  const partial = end - start < TALLY_MS - 1000;
  $("tally-overview").textContent =
    overviewText(tally, articles) +
    (partial ? " Earlier edits couldn't be loaded, so the tally is still building up to 2 minutes." : "");
  $("tally-types-text").textContent = typesText(edits, types);
  $("tally-articles-text").textContent = articlesText(articles);

  const focused = $("tally-articles").contains(document.activeElement) && document.activeElement.href;
  const shown = articles.slice(0, MAX_ARTICLES);
  $("tally-articles").replaceChildren(
    ...shown.map((article) =>
      tallyRow([
        articleLink(article.title),
        number(article.edits.length),
        number(editorCount(article.edits)),
        countByType(article.edits)
          .map(([type, count]) => (count > 1 ? `${type.name} (${count})` : type.name))
          .join(", "),
        signed(article.change),
      ])
    )
  );
  if (focused) [...$("tally-articles").querySelectorAll("a")].find((a) => a.href === focused)?.focus();
  $("tally-more").textContent =
    articles.length > shown.length
      ? `Showing ${shown.length} of ${number(articles.length)} articles.`
      : "";
}

function refreshTally() {
  // While a notice is showing, check every time so the tally appears as soon as it can
  if (!$("tally-notice").hidden || Date.now() - tallyDrawnAt >= TALLY_REFRESH_MS) renderTally();
}
