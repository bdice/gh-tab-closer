const api = globalThis.browser ?? globalThis.chrome;
const refreshButton = document.querySelector("#refresh");
const summary = document.querySelector("#summary");
const progress = document.querySelector("#progress");
const progressBar = document.querySelector("#progress-bar");
const progressCount = document.querySelector("#progress-count");
const details = document.querySelector("#details");
const manualStatus = document.querySelector("#manual-status");
const list = document.querySelector("#matches");
const closeTabs = document.querySelector("#close-tabs");

const matches = new Map();
const removedDuringScan = new Set();
let scanning = false;
let closingBatch = false;
let pendingCloses = 0;
let activeRequest;

function tabs(count) {
  return `${count} ${count === 1 ? "tab" : "tabs"}`;
}

function showDetails(text = "") {
  details.textContent = text;
  details.hidden = !text;
}

function updateControls() {
  list.hidden = matches.size === 0;
  closeTabs.hidden = list.hidden;
  closeTabs.textContent = `Close ${tabs(matches.size)}`;
  closeTabs.disabled = refreshButton.disabled = scanning || closingBatch || pendingCloses > 0;
}

function clearMatches() {
  matches.clear();
  list.replaceChildren();
  updateControls();
}

function addMatch(match) {
  if (!match || matches.has(match.id) || removedDuringScan.has(match.id)) return;

  const entry = document.createElement("li");
  const description = document.createElement("div");
  const title = document.createElement("div");
  title.className = "tab-title";
  title.textContent = match.title || match.label;
  description.append(title);

  if (match.title && match.label && match.title !== match.label) {
    const label = document.createElement("div");
    label.className = "tab-label";
    label.textContent = match.label;
    description.append(label);
  }

  const state = document.createElement("span");
  state.className = "state";
  if (match.state === "merged") state.classList.add("state-merged");
  state.textContent = match.state === "merged" ? "Merged" : "Closed";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "close-tab";
  const closeLabel = `Close tab for ${match.label}`;
  button.setAttribute("aria-label", closeLabel);
  button.title = closeLabel;
  button.textContent = "×";
  const row = { match, entry, button };
  button.addEventListener("click", () => closeOne(row));

  entry.append(description, state, button);
  matches.set(match.id, row);
  list.append(entry);
  updateControls();
}

function readySummary() {
  return matches.size ? `${tabs(matches.size)} ready to close` : "No tabs ready to close";
}

function removeMatch(id) {
  if (scanning) removedDuringScan.add(id);
  const row = matches.get(id);
  if (!row) return;

  const hadFocus = document.activeElement === row.button;
  const nextButton = row.entry.nextElementSibling?.querySelector(".close-tab");
  row.entry.remove();
  matches.delete(id);
  updateControls();
  if (!scanning && !closingBatch) summary.textContent = readySummary();

  if (hadFocus) {
    const nextControl = nextButton ?? list.querySelector(".close-tab") ??
      (refreshButton.disabled ? summary : refreshButton);
    nextControl.focus({ preventScroll: true });
  }
}

async function request(message) {
  const result = await api.runtime.sendMessage(message);
  if (!result || result.error) throw new Error(result?.error);
  return result;
}

async function sendWithProgress(message) {
  const requestId = crypto.randomUUID();
  activeRequest = { requestId, verb: message.type === "scan" ? "checked" : "processed" };
  progressBar.removeAttribute("value");
  progressCount.hidden = true;
  progress.hidden = false;
  try {
    return await request({ ...message, requestId });
  } finally {
    activeRequest = undefined;
    progress.hidden = true;
  }
}

api.runtime.onMessage.addListener((message) => {
  if (message?.type !== "progress" || !activeRequest || message.requestId !== activeRequest.requestId) return;

  const { completed, total, match } = message;
  if (scanning) addMatch(match);
  if (completed < progressBar.value) return;
  progressBar.max = total;
  progressBar.value = completed;
  progressCount.textContent = `${completed} of ${tabs(total)} ${activeRequest.verb}`;
  progressCount.hidden = false;
});

api.tabs.onRemoved.addListener(removeMatch);

async function scan(refresh = false) {
  scanning = true;
  removedDuringScan.clear();
  clearMatches();
  summary.textContent = refresh ? "Checking GitHub for fresh statuses…" : "Checking GitHub tabs…";
  showDetails();
  manualStatus.textContent = "";

  try {
    const result = await sendWithProgress({ type: "scan", refresh });
    for (const match of result.matches) addMatch(match);

    if (matches.size || result.matches.length) {
      summary.textContent = readySummary();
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
    scanning = false;
    removedDuringScan.clear();
    updateControls();
  }
}

async function closeOne({ match, button }) {
  if (closingBatch || button.hasAttribute("aria-disabled")) return;
  button.setAttribute("aria-disabled", "true");
  pendingCloses++;
  updateControls();
  manualStatus.textContent = `Checking ${match.label} before closing…`;

  try {
    const { outcome } = await request({ type: "closeTab", match: { id: match.id, key: match.key } });
    if (outcome === "closed") {
      removeMatch(match.id);
      manualStatus.textContent = `Closed the tab for ${match.label}.`;
    } else if (outcome === "open") {
      removeMatch(match.id);
      manualStatus.textContent = `GitHub reports that ${match.label} is open.`;
    } else {
      manualStatus.textContent = `Couldn’t close the tab for ${match.label}. The tab or its GitHub status may have changed.`;
    }
  } catch {
    manualStatus.textContent = `Couldn’t close the tab for ${match.label}. Try again.`;
  } finally {
    pendingCloses--;
    button.removeAttribute("aria-disabled");
    updateControls();
  }
}

async function closeMatches() {
  closingBatch = true;
  updateControls();
  for (const { button } of matches.values()) button.disabled = true;
  summary.textContent = "Verifying and closing tabs…";
  showDetails();
  manualStatus.textContent = "";

  try {
    const candidates = Array.from(matches.values(), ({ match }) => match);
    const result = await sendWithProgress({ type: "close", matches: candidates });
    summary.textContent = result.closed ? `Closed ${tabs(result.closed)}` : "No tabs closed";
    if (result.skipped) showDetails(`Skipped ${tabs(result.skipped)}. Refresh to check them again.`);
  } catch (error) {
    summary.textContent = error.message || "Couldn't finish closing tabs.";
    showDetails("Refresh to see which tabs are still open.");
  } finally {
    closingBatch = false;
    clearMatches();
    refreshButton.focus();
  }
}

refreshButton.addEventListener("click", () => scan(true));
closeTabs.addEventListener("click", closeMatches);
scan();
