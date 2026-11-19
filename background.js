"use strict";

const api = globalThis.browser ?? chrome;
const reviewUrl = api.runtime.getURL("review.html");
const github = "https://github.com";
const timeout = 8000;
const maxConcurrentChecks = 4;
const cacheLifetime = 60 * 60 * 1000;
const rateLimited = { reason: "rate-limited" };
const cacheReady = api.storage.session.get("statuses")
  .then(({ statuses }) => new Map(Object.entries(statuses ?? {})), () => new Map());
let cacheWrite = Promise.resolve();
const closingTabs = new Set();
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
async function readGitHubPage(url, deadline, credentials = "same-origin") {
  if (credentials === "same-origin" && location.origin !== "https://github.com") return null;

  const response = await fetch(url, {
    credentials,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(deadline),
  });
  if (response.status === 429) return { reason: "rate-limited" };
  if (!response.ok) return null;

  const html = await response.text();
  // The worker has no DOM. Extract GitHub's generated metadata and embedded repo data.
  const canonical = html.match(/<meta\b(?=[^>]*\sproperty="og:url")(?=[^>]*\scontent="([^"]+)")[^>]*>/i)?.[1];
  if (typeof canonical !== "string" || canonical.toLowerCase() !== url.toLowerCase()) return null;

  const repoApp = html.match(/<react-app\b[^>]*\sapp-name="repo"[^>]*>([\s\S]*?)<\/react-app>/i)?.[1];
  const json = repoApp?.match(
    /<script\b(?=[^>]*\stype="application\/json")(?=[^>]*\sdata-target="react-app\.embeddedData")[^>]*>([\s\S]*?)<\/script>/i,
  )?.[1];
  const isPull = new URL(url).pathname.split("/")[3] === "pull";
  if (json) {
    const payload = JSON.parse(json).payload;
    const item = isPull
      ? payload?.pullRequestsLayoutRoute?.pullRequest
      : payload?.issueViewerRoute?.data?.repository?.issue;
    const state = item?.state?.toLowerCase();
    if (String(item?.number) === url.split("/").at(-1) &&
        (state === "open" || state === "closed" || (isPull && state === "merged"))) {
      return { state, title: item.title };
    }
  }

  if (isPull && typeof document !== "undefined") {
    // Some accounts still receive GitHub's server-rendered pull request header.
    // A template parses its markup without loading resources or running scripts.
    const template = document.implementation.createHTMLDocument().createElement("template");
    template.innerHTML = html;
    const page = template.content;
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
  if (response.status === 429 || (response.status === 403 && (
    response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")
  ))) return rateLimited;
  if (!response.ok) return null;

  const data = await response.json();
  if (String(data.number) !== item.number || itemForUrl(data.html_url)?.key !== item.key) return null;
  if (data.state === "open") return { state: "open", title: data.title };
  if (data.state !== "closed") return null;
  return { state: data.pull_request?.merged_at ? "merged" : "closed", title: data.title };
}

async function lookUpStatus(tab, item, job) {
  let pageChecked = false;
  let pageStatus;
  if (!tab.discarded) {
    try {
      const [injection] = await api.scripting.executeScript({
        target: { tabId: tab.id },
        injectImmediately: true,
        func: readGitHubPage,
        args: [item.url, timeout],
      });
      pageChecked = injection && !injection.error;
      pageStatus = injection?.result;
    } catch {
      // A tab can navigate or become inaccessible while the check is running.
    }
  }

  if (!pageChecked) {
    // Background requests can use the default session. Container and private
    // sessions must be checked in their original tab or without credentials.
    const defaultSession = !tab.incognito && (!tab.cookieStoreId || tab.cookieStoreId === "firefox-default");
    pageStatus = await readGitHubPage(item.url, timeout, defaultSession ? "include" : "omit")
      .catch(() => null);
  }
  if (pageStatus?.state) return pageStatus;
  if (!job.publicChecks.has(item.key)) {
    if (job.publicLimited) return rateLimited;
    job.publicChecks.set(item.key, readPublicStatus(item).catch(() => null));
  }
  const publicStatus = await job.publicChecks.get(item.key);
  if (publicStatus?.reason === rateLimited.reason) job.publicLimited = true;
  return publicStatus ?? pageStatus;
}

async function startCheck(useCache) {
  const cache = await cacheReady;
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now - entry.checkedAt >= cacheLifetime) cache.delete(key);
  }
  return { cache, useCache, cached: 0, checks: new Map(), publicChecks: new Map(), publicLimited: false };
}

function saveCache(cache) {
  cacheWrite = cacheWrite
    .then(() => api.storage.session.set({ statuses: Object.fromEntries(cache) }))
    .catch(() => {});
  return cacheWrite;
}

async function statusForTab(tab, item, job) {
  const key = JSON.stringify([Boolean(tab.incognito), tab.cookieStoreId ?? "", item.key]);
  const cached = job.useCache && job.cache.get(key);
  if (cached && Date.now() - cached.checkedAt < cacheLifetime) {
    job.cached++;
    return cached.status;
  }

  const pending = job.checks.get(key);
  if (pending) {
    const status = await pending;
    if (status?.state || tab.discarded) return status;
  }

  const startedAt = performance.timeOrigin + performance.now();
  const check = lookUpStatus(tab, item, job);
  job.checks.set(key, check);
  const status = await check;
  if (status?.state && startedAt >= (job.cache.get(key)?.startedAt ?? 0)) {
    job.cache.set(key, { startedAt, checkedAt: Date.now(), status });
  }
  return status;
}

function isMatch(status) {
  return status?.state === "closed" || status?.state === "merged";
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
      reportProgress(++completed, items.length, results[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function scan(useCache, reportProgress) {
  const tabs = await api.tabs.query({ url: "https://github.com/*" });
  const candidates = tabs.flatMap((tab) => {
    const item = itemForUrl(tab.url);
    return item && Number.isInteger(tab.id) ? [{ id: tab.id, item, windowId: tab.windowId }] : [];
  });
  const job = await startCheck(useCache);
  const found = await checkEach(candidates, reportProgress, async ({ id, item }) => {
    try {
      const tab = await api.tabs.get(id);
      if (itemForUrl(tab.url)?.key !== item.key) return null;
      const status = await statusForTab(tab, item, job);
      return { id, key: item.key, label: item.label, discarded: tab.discarded, ...status };
    } catch {
      return null;
    }
  });
  await saveCache(job.cache);
  const unknown = found.filter((tab) => !tab?.state);
  return {
    total: candidates.length,
    windows: new Set(candidates.map(({ windowId }) => windowId)).size,
    cached: job.cached,
    open: found.filter((tab) => tab?.state === "open").length,
    unknown: unknown.length,
    unloaded: unknown.filter((tab) => tab?.discarded).length,
    rateLimited: unknown.filter((tab) => tab?.reason === rateLimited.reason).length,
    matches: found.filter(isMatch),
  };
}

function canCloseTab(tab, key) {
  return itemForUrl(tab.url)?.key === key &&
    (!tab.pendingUrl || itemForUrl(tab.pendingUrl)?.key === key) &&
    (tab.discarded || tab.status !== "loading");
}

async function closeTab({ id, key }, job) {
  if (closingTabs.has(id)) return "skipped";
  closingTabs.add(id);
  try {
    const tab = await api.tabs.get(id);
    if (!canCloseTab(tab, key)) return "skipped";
    const status = await statusForTab(tab, itemForUrl(tab.url), job);
    if (status?.state === "open") return "open";
    if (!isMatch(status) || !canCloseTab(await api.tabs.get(id), key)) return "skipped";
    await api.tabs.remove(id);
    return "closed";
  } catch {
    return "skipped";
  } finally {
    closingTabs.delete(id);
  }
}

async function closeOne(match) {
  const job = await startCheck(false);
  const outcome = await closeTab(match, job);
  await saveCache(job.cache);
  return { outcome };
}

async function closeMatches(matches, reportProgress) {
  if (closing) return { error: "A tab cleanup is already running." };
  closing = true;
  try {
    const job = await startCheck(false);
    const results = await checkEach(matches, reportProgress, (match) => closeTab(match, job));
    await saveCache(job.cache);
    const closed = results.filter((result) => result === "closed").length;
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
  function reportProgress(completed, total, result) {
    // The review may close while the background operation is still running.
    if (typeof requestId === "string") {
      const match = isMatch(result) ? result : undefined;
      api.runtime.sendMessage({ type: "progress", requestId, completed, total, match }).catch(() => {});
    }
  }
  let operation;
  if (message?.type === "scan") {
    operation = scan(message.refresh !== true, reportProgress);
  } else if (message?.type === "close" && Array.isArray(message.matches)) {
    operation = closeMatches(message.matches, reportProgress);
  } else if (message?.type === "closeTab" && Number.isInteger(message.match?.id) &&
             typeof message.match.key === "string") {
    operation = closeOne(message.match);
  } else {
    return false;
  }
  operation.then(sendResponse, () => sendResponse({ error: "Couldn’t complete the tab check. Try again." }));
  return true;
});
