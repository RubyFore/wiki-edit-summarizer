// Asks server.py for a summary of the tally, written by Claude Haiku.
// Uses the tally from tally.js and $ from app.js, so it loads after both.

"use strict";

const MAX_SUMMARY_ARTICLES = 15;
const MAX_SUMMARY_NOTES = 40;

// What the server needs to know: counts, the busiest articles and the common notes
function summaryRequest({ start, end, edits }) {
  const articles = groupByArticle(edits);
  const notes = new Map();
  for (const { note } of edits) if (note) notes.set(note, (notes.get(note) ?? 0) + 1);
  return {
    start: Math.round(start),
    end: Math.round(end),
    edits: edits.length,
    articles: articles.length,
    editors: editorCount(edits),
    bots: edits.filter((edit) => edit.bot).length,
    change: edits.reduce((sum, edit) => sum + edit.change, 0),
    types: countByType(edits).map(([type, count]) => ({ name: type.name, count })),
    top_articles: articles.slice(0, MAX_SUMMARY_ARTICLES).map((article) => ({
      title: article.title,
      edits: article.edits.length,
      editors: editorCount(article.edits),
      change: article.change,
      types: countByType(article.edits).map(([type]) => type.name),
    })),
    notes: [...notes]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_SUMMARY_NOTES)
      .map(([note, count]) => ({ note, count })),
  };
}

function showSummary(status, text) {
  if (text !== undefined) $("summary-text").textContent = text;
  $("summary-status").textContent = status;
}

const dollars = (value) => `$${value.toFixed(value < 0.01 ? 4 : 2)}`;

async function requestSummary() {
  const tally = frozen ? frozen.tally : tallySnapshot();
  if (!tally?.edits.length) {
    showSummary("There are no edits to summarize yet.");
    return;
  }
  $("summarize").disabled = true;
  showSummary("Asking Claude for a summary...");
  try {
    const response = await fetch("/summary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(summaryRequest(tally)),
    });
    const reply = await response.json().catch(() => ({}));
    if (!response.ok || !reply.summary) {
      showSummary(reply.error ?? "The summary server didn't answer. Is server.py running?");
      return;
    }
    const period = `${clock(reply.start)} to ${clock(reply.end)}`;
    showSummary(
      `Summary of ${period}, written by Claude Haiku, an AI model, so it may contain mistakes. ` +
        (reply.reused
          ? "A new summary is written at most once a minute, so this is the latest one."
          : `It cost ${dollars(reply.cost_usd)}; ${dollars(reply.spent_today_usd)} of today's ` +
            `${dollars(reply.budget_usd)} budget is used.`),
      reply.summary
    );
  } catch {
    showSummary("The summary server didn't answer. Is server.py running?");
  } finally {
    $("summarize").disabled = false;
  }
}

if (location.protocol === "file:") {
  $("summarize").disabled = true;
  showSummary("Summaries need the local server. In this folder run: python server.py, then open http://localhost:8000");
}
$("summarize").addEventListener("click", requestSummary);
