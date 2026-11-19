"use strict";

const api = globalThis.browser ?? chrome;
const reviewUrl = api.runtime.getURL("review.html");
const github = "https://github.com";
const timeout = 8000;
const maxConcurrentChecks = 4;
let closing = false;

function itemForUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin !== github || url.username || url.password) return null;

    const match = url.pathname.match(
      /^\/([\w.-]+)\/([\w.-]+)\/(issues|pull)\/([1-9]\d*)(\/.*)?$/,
    );
    if (!match) return null;

    const [, owner, repo, kind, number, suffix = ""] = match;
    if (suffix && suffix !== "/" && (
      kind !== "pull" || !/^\/(files|changes|commits|checks|conflicts)(\/|$)/.test(suffix)
    )) return null;

    const label = `${owner}/${repo} #${number}`;
    const key = label.toLowerCase();
    return { owner, repo, number, key, label, url: `${github}/${owner}/${repo}/${kind}/${number}` };
  } catch {
    return null;
  }
}

// This function is serialized and runs in the tab's isolated content-script context.
async function readGitHubPage(url, deadline) {
  if (location.origin !== "https://github.com") return null;

  const response = await fetch(url, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(deadline),
  });
  if (!response.ok) return null;

  // A template parses GitHub's HTML without loading its resources or running scripts.
  const template = document.implementation.createHTMLDocument().createElement("template");
  template.innerHTML = await response.text();
  const page = template.content;
  const canonical = page.querySelector('meta[property="og:url"]')?.content;
  if (typeof canonical !== "string" || canonical.toLowerCase() !== url.toLowerCase()) return null;

  const json = page.querySelector(
    'react-app[app-name="repo"] > script[type="application/json"][data-target="react-app.embeddedData"]',
  );
  const isPull = new URL(url).pathname.split("/")[3] === "pull";
  if (json) {
    const payload = JSON.parse(json.textContent).payload;
    const item = isPull
      ? payload?.pullRequestsLayoutRoute?.pullRequest
      : payload?.issueViewerRoute?.data?.repository?.issue;
    const state = item?.state?.toLowerCase();
    if (String(item?.number) === url.split("/").at(-1) &&
        (state === "open" || state === "closed" || (isPull && state === "merged"))) {
      return { state, title: item.title };
    }
  }

  if (isPull) {
    // Some accounts still receive GitHub's server-rendered pull request header.
    const badge = page.querySelector("#partial-discussion-header .gh-header-meta .State");
    for (const state of ["open", "closed", "merged"]) {
      if (badge?.classList.contains(`State--${state}`)) {
        return { state, title: page.querySelector('meta[property="og:title"]')?.content };
      }
    }
  }
  return null;
}

async function readPublicStatus(item) {
  const url = `https://api.github.com/repos/${item.owner}/${item.repo}/issues/${item.number}`;
  const response = await fetch(url, {
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) return null;

  const data = await response.json();
  if (String(data.number) !== item.number || itemForUrl(data.html_url)?.key !== item.key) return null;
  if (data.state === "open") return { state: "open", title: data.title };
  if (data.state !== "closed") return null;
  return { state: data.pull_request?.merged_at ? "merged" : "closed", title: data.title };
}

async function statusForTab(tab, item, publicChecks) {
  if (!tab.discarded) {
    try {
      const [injection] = await api.scripting.executeScript({
        target: { tabId: tab.id },
        injectImmediately: true,
        func: readGitHubPage,
        args: [item.url, timeout],
      });
      if (injection?.result) return injection.result;
    } catch {
      // A tab can navigate or become inaccessible while the check is running.
    }
  }

  if (!publicChecks.has(item.key)) {
    publicChecks.set(item.key, readPublicStatus(item).catch(() => null));
  }
  return publicChecks.get(item.key);
}

async function checkEach(items, reportProgress, check) {
  let next = 0;
  let completed = 0;
  const results = new Array(items.length);
  if (items.length) reportProgress(completed, items.length);
  const workers = Array.from({ length: Math.min(maxConcurrentChecks, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await check(items[index]);
      reportProgress(++completed, items.length);
    }
  });
  await Promise.all(workers);
  return results;
}

async function scan(reportProgress) {
  const tabs = await api.tabs.query({ url: "https://github.com/*" });
  const candidates = tabs.flatMap((tab) => {
    const item = itemForUrl(tab.url);
    return item && Number.isInteger(tab.id) ? [{ id: tab.id, item }] : [];
  });
  const publicChecks = new Map();
  const found = await checkEach(candidates, reportProgress, async ({ id, item }) => {
    try {
      const tab = await api.tabs.get(id);
      if (itemForUrl(tab.url)?.key !== item.key) return null;
      const status = await statusForTab(tab, item, publicChecks);
      return status && { id, key: item.key, label: item.label, ...status };
    } catch {
      return null;
    }
  });
  return {
    total: candidates.length,
    open: found.filter((tab) => tab?.state === "open").length,
    unknown: found.filter((tab) => tab === null).length,
    matches: found.filter((tab) => tab?.state === "closed" || tab?.state === "merged"),
  };
}

function canCloseTab(tab, key) {
  return itemForUrl(tab.url)?.key === key &&
    (!tab.pendingUrl || itemForUrl(tab.pendingUrl)?.key === key) &&
    (tab.discarded || tab.status !== "loading");
}

async function closeMatches(matches, reportProgress) {
  if (closing) return { error: "A tab cleanup is already running." };
  closing = true;
  try {
    const publicChecks = new Map();
    const results = await checkEach(matches, reportProgress, async ({ id, key }) => {
      try {
        const tab = await api.tabs.get(id);
        if (!canCloseTab(tab, key)) return false;
        const status = await statusForTab(tab, itemForUrl(tab.url), publicChecks);
        if (status?.state !== "closed" && status?.state !== "merged") return false;
        if (!canCloseTab(await api.tabs.get(id), key)) return false;
        await api.tabs.remove(id);
        return true;
      } catch {
        return false;
      }
    });
    const closed = results.filter(Boolean).length;
    return { closed, skipped: matches.length - closed };
  } finally {
    closing = false;
  }
}

async function openReview({ windowId }) {
  try {
    const [review] = await api.runtime.getContexts({
      contextTypes: ["TAB"],
      documentUrls: [reviewUrl],
      windowIds: [windowId],
    });
    if (review) {
      await api.tabs.update(review.tabId, { active: true });
      return;
    }
  } catch {
    // Open a new review if the existing tab closed before it could be activated.
  }
  await api.tabs.create({ windowId, url: reviewUrl });
}

api.action.onClicked.addListener(openReview);

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.url !== reviewUrl) return false;
  const requestId = message?.requestId;
  function reportProgress(completed, total) {
    // The review may close while the background operation is still running.
    if (typeof requestId === "string") {
      api.runtime.sendMessage({ type: "progress", requestId, completed, total }).catch(() => {});
    }
  }
  let operation;
  if (message?.type === "scan") {
    operation = scan(reportProgress);
  } else if (message?.type === "close" && Array.isArray(message.matches)) {
    operation = closeMatches(message.matches, reportProgress);
  } else {
    return false;
  }
  operation.then(sendResponse, () => sendResponse({ error: "Couldn’t complete the tab check. Try again." }));
  return true;
});
