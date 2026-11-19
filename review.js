const api = globalThis.browser ?? globalThis.chrome;
const refreshButton = document.querySelector("#refresh");
const summary = document.querySelector("#summary");
const progress = document.querySelector("#progress");
const progressBar = document.querySelector("#progress-bar");
const progressCount = document.querySelector("#progress-count");
const details = document.querySelector("#details");
const list = document.querySelector("#matches");
const closeTabs = document.querySelector("#close-tabs");

let matches = [];
let activeRequest;

function tabs(count) {
  return `${count} ${count === 1 ? "tab" : "tabs"}`;
}

function showDetails(text = "") {
  details.textContent = text;
  details.hidden = !text;
}

function renderMatches() {
  list.replaceChildren();
  for (const match of matches) {
    const entry = document.createElement("li");
    const description = document.createElement("div");
    const title = document.createElement("div");
    const state = document.createElement("span");
    title.className = "tab-title";
    title.textContent = match.title || match.label;
    description.append(title);

    if (match.title && match.label && match.title !== match.label) {
      const label = document.createElement("div");
      label.className = "tab-label";
      label.textContent = match.label;
      description.append(label);
    }

    state.className = "state";
    if (match.state === "merged") {
      state.classList.add("state-merged");
      state.textContent = "Merged";
    } else {
      state.textContent = "Closed";
    }

    entry.append(description, state);
    list.append(entry);
  }

  list.hidden = matches.length === 0;
  closeTabs.hidden = list.hidden;
  closeTabs.textContent = `Close ${tabs(matches.length)}`;
}

async function send(message) {
  const requestId = crypto.randomUUID();
  activeRequest = { requestId, verb: message.type === "scan" ? "checked" : "processed" };
  progressBar.removeAttribute("value");
  progressCount.hidden = true;
  progress.hidden = false;
  try {
    const result = await api.runtime.sendMessage({ ...message, requestId });
    if (!result || result.error) {
      throw new Error(result?.error);
    }
    return result;
  } finally {
    activeRequest = undefined;
    progress.hidden = true;
  }
}

api.runtime.onMessage.addListener((message) => {
  if (message?.type !== "progress" || !activeRequest || message.requestId !== activeRequest.requestId) return;

  const { completed, total } = message;
  if (completed < progressBar.value) return;
  progressBar.max = total;
  progressBar.value = completed;
  progressCount.textContent = `${completed} of ${tabs(total)} ${activeRequest.verb}`;
  progressCount.hidden = false;
});

async function scan(refresh = false) {
  refreshButton.disabled = true;
  matches = [];
  renderMatches();
  summary.textContent = refresh ? "Checking GitHub for fresh statuses…" : "Checking GitHub tabs…";
  showDetails();

  try {
    const result = await send({ type: "scan", refresh });
    matches = result.matches;
    renderMatches();

    if (matches.length) {
      summary.textContent = `${tabs(matches.length)} ready to close`;
    } else if (result.total) {
      summary.textContent = "No closed or merged tabs found";
    } else {
      summary.textContent = "No GitHub issue or pull request tabs found";
    }

    const counts = [];
    if (result.total) {
      const windows = `${result.windows} ${result.windows === 1 ? "window" : "windows"}`;
      counts.push(`${tabs(result.total)} checked across ${windows}.`);
    }
    if (result.cached) counts.push(`Used cached status for ${tabs(result.cached)}.`);
    if (result.open) counts.push(`${tabs(result.open)} still open.`);
    if (result.unknown) counts.push(`Couldn't verify ${tabs(result.unknown)}.`);
    if (result.unloaded) {
      counts.push(`That includes ${result.unloaded} unloaded ${result.unloaded === 1 ? "tab" : "tabs"}.`);
    }
    if (result.rateLimited) {
      counts.push(`GitHub rate-limited ${result.rateLimited} ${result.rateLimited === 1 ? "check" : "checks"}.`);
    }
    showDetails(counts.join(" "));
  } catch (error) {
    summary.textContent = error.message || "Couldn't scan GitHub tabs.";
  } finally {
    refreshButton.disabled = false;
  }
}

async function closeMatches() {
  closeTabs.disabled = true;
  refreshButton.disabled = true;
  summary.textContent = "Verifying and closing tabs…";
  showDetails();

  try {
    const result = await send({ type: "close", matches });
    matches = [];
    renderMatches();
    summary.textContent = result.closed ? `Closed ${tabs(result.closed)}` : "No tabs closed";
    if (result.skipped) showDetails(`Skipped ${tabs(result.skipped)}. Refresh to check them again.`);
  } catch (error) {
    summary.textContent = error.message || "Couldn't finish closing tabs.";
    matches = [];
    renderMatches();
    showDetails("Refresh to see which tabs are still open.");
  } finally {
    closeTabs.disabled = false;
    refreshButton.disabled = false;
    refreshButton.focus();
  }
}

refreshButton.addEventListener("click", () => scan(true));
closeTabs.addEventListener("click", closeMatches);
scan();
