// Shows the latest summary of the last 2 minutes on English Wikipedia, written by
// Claude Haiku. The server fetches the edits itself, so the page sends nothing.
// Uses $ and clock from app.js and tally.js, so it loads after both.

"use strict";

function showSummary(status, text) {
  if (text !== undefined) $("summary-text").textContent = text;
  $("summary-status").textContent = status;
}

const dollars = (value) => `$${value.toFixed(value < 0.01 ? 4 : 2)}`;

async function requestSummary() {
  $("summarize").disabled = true;
  showSummary("Asking Claude for a summary...");
  try {
    const response = await fetch("api/summary", { cache: "no-store" });
    const reply = await response.json().catch(() => ({}));
    if (!response.ok || !reply.summary) {
      showSummary(reply.error ?? "The summary service didn't answer. Try again later.");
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
    showSummary("The summary service didn't answer. Try again later.");
  } finally {
    $("summarize").disabled = false;
  }
}

if (location.protocol === "file:") {
  $("summarize").disabled = true;
  showSummary("Summaries need the site's web address. On this Mac, run python server.py in this folder, then open http://localhost:8000");
}
$("summarize").addEventListener("click", requestSummary);
