const searchEngines = {
  site: { name: "站内" },
  google: { name: "Google", url: "https://www.google.com/search?q=" },
  bing: { name: "Bing", url: "https://www.bing.com/search?q=" },
  baidu: { name: "百度", url: "https://www.baidu.com/s?wd=" },
  github: { name: "GitHub", url: "https://github.com/search?q=" },
  bilibili: { name: "Bilibili", url: "https://search.bilibili.com/all?keyword=" },
  docker: { name: "Docker", url: "https://hub.docker.com/search?q=" },
};

const SEARCH_HISTORY_KEY = "chisa-nav-search-history-v1";
const MAX_SEARCH_HISTORY = 40;
const MAX_SUGGESTIONS = 10;
const SUGGEST_DEBOUNCE_MS = 90;
const GOOGLE_FALLBACK_MS = 500;
const suggestionCache = new Map();

const state = {
  settings: {},
  groups: [],
  links: [],
  navigationQuery: "",
  suggestions: [],
  activeSuggestionIndex: -1,
  searchEngine: "google",
};

const root = document.documentElement;
const navigationRoot = document.querySelector("#navigationRoot");
const searchForm = document.querySelector("#searchForm");
const searchInput = document.querySelector("#searchInput");
const engineTabs = document.querySelector("#engineTabs");
const searchInputWrap = document.querySelector("#searchInputWrap");
const suggestionPanel = document.querySelector("#suggestionPanel");
const suggestionList = document.querySelector("#suggestionList");
const suggestionStatus = document.querySelector("#suggestionStatus");
const themeButton = document.querySelector("#themeButton");
let suggestionTimer = null;
let suggestionController = null;

// 整页共用一个柔光层。只移动渐变，不改动面板的模糊或壁纸。
function setupGlassHighlight() {
  const enabled = window.matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
  const shell = document.querySelector(".page-shell");
  const layer = document.createElement("span");
  const spot = document.createElement("span");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position:absolute;inset:0;z-index:-1;overflow:hidden;border-radius:inherit;pointer-events:none";
  spot.style.cssText = "position:absolute;left:0;top:0;width:270px;height:270px;background:radial-gradient(closest-side,rgb(235,246,255),transparent)";
  layer.append(spot);
  let frame = 0;
  let x, y;

  function clear() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    layer.remove();
  }

  function followPointer(event) {
    if (!enabled.matches || event.pointerType !== "mouse") return;
    const panel = event.target.closest(".glass, .dashboard-link-list");
    if (!panel || suggestionPanel.contains(event.target)) return clear();
    if (layer.parentElement !== panel) panel.append(layer);
    x = event.clientX;
    y = event.clientY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const rect = layer.getBoundingClientRect();
      spot.style.transform = `translate(${x - rect.left - 135}px, ${y - rect.top - 135}px)`;
    });
  }
  shell.addEventListener("pointerleave", clear);
  window.addEventListener("scroll", clear, { passive: true });
  enabled.addEventListener("change", clear);

  return function setGlowStrength(percent) {
    spot.style.opacity = percent / 100;
    if (percent > 0) {
      shell.addEventListener("pointermove", followPointer, { passive: true });
    } else {
      shell.removeEventListener("pointermove", followPointer);
      clear();
    }
  };
}

function applyTheme(theme) {
  const requested = ["auto", "light", "dark"].includes(theme) ? theme : "auto";
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = requested === "auto" ? (prefersDark ? "dark" : "light") : requested;

  root.dataset.theme = resolved;
  localStorage.setItem("chisa-nav-theme", requested);

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute("content", resolved === "dark" ? "#060b14" : "#172334");

  if (themeButton) {
    themeButton.disabled = false;
    themeButton.textContent = resolved === "dark" ? "☀" : "◐";
    const modeText = requested === "auto" ? `跟随系统（当前${resolved === "dark" ? "深色" : "浅色"}）` : (resolved === "dark" ? "深色" : "浅色");
    themeButton.title = `${modeText}，点击切换主题`;
    themeButton.setAttribute("aria-label", `${modeText}，点击切换主题`);
  }
}

function cycleTheme() {
  const current = localStorage.getItem("chisa-nav-theme") || state.settings.default_theme || "auto";
  const order = ["auto", "light", "dark"];
  const index = order.indexOf(current);
  applyTheme(order[(index < 0 ? 0 : index + 1) % order.length]);
}

function updateClock() {
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 6 ? "夜深了" : hour < 11 ? "早上好" : hour < 14 ? "中午好" : hour < 18 ? "下午好" : "晚上好";
  const name = state.settings.greeting_name || "浅咲";
  document.querySelector("#greetingText").textContent = `${greeting}，${name}`;
  document.querySelector("#clockText").textContent = new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  document.querySelector("#dateText").textContent = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(now);
}

function faviconFor(link) {
  if (link.icon_url) return link.icon_url;
  try {
    return `${new URL(link.url).origin}/favicon.ico`;
  } catch {
    return "";
  }
}

function displayGroupName(group) {
  const name = String(group?.name || "").trim();
  if (["常用网站", "常用网址", "常用链接"].includes(name)) return "常用";
  return name || "未命名";
}

function createDashboardLinkCard(link, group, template) {
  const card = template.content.firstElementChild.cloneNode(true);
  card.href = link.url;
  card.target = Number(link.open_in_new_tab) === 1 ? "_blank" : "_self";
  card.rel = "noopener noreferrer";
  card.title = link.description || `${link.title} · ${safeHostname(link.url)}`;
  card.querySelector(".link-title").textContent = link.title;
  card.querySelector(".link-description").textContent = link.description || safeHostname(link.url);

  const groupTag = card.querySelector(".link-group-tag");
  groupTag.textContent = group ? displayGroupName(group) : "";
  groupTag.hidden = true;

  const icon = card.querySelector(".link-icon");
  const iconWrap = card.querySelector(".link-icon-wrap");
  card.querySelector(".link-icon-fallback").textContent = (link.title || "?").slice(0, 1).toUpperCase();
  const iconUrl = faviconFor(link);
  if (!iconUrl) {
    iconWrap.classList.add("is-fallback");
  } else {
    icon.src = iconUrl;
    icon.addEventListener("error", () => iconWrap.classList.add("is-fallback"), { once: true });
  }
  return card;
}

function renderDashboardGroup(group, links, template) {
  const section = document.createElement("section");
  section.className = "dashboard-group";

  const heading = document.createElement("div");
  heading.className = "dashboard-group-heading";
  const title = document.createElement("h2");
  title.textContent = displayGroupName(group);
  const count = document.createElement("span");
  count.textContent = `${links.length}`;
  heading.append(title, count);

  if (group?.description) {
    const description = document.createElement("p");
    description.textContent = group.description;
    heading.append(description);
  }

  const list = document.createElement("div");
  list.className = "dashboard-link-list";
  for (const link of links) {
    list.append(createDashboardLinkCard(link, group, template));
  }

  section.append(heading, list);
  return section;
}

function renderNavigation(query = "") {
  state.navigationQuery = query;
  navigationRoot.innerHTML = "";
  const matches = query ? state.links.filter((link) =>
    [link.title, link.description, link.url].some((text) => normalizeSearchText(text).includes(query)),
  ) : state.links;
  const template = document.querySelector("#linkCardTemplate");
  const dashboard = document.createElement("div");
  dashboard.className = "dashboard-grid";
  for (const group of state.groups) {
    const links = matches.filter((link) => Number(link.group_id) === Number(group.id));
    if (links.length) dashboard.append(renderDashboardGroup(group, links, template));
  }

  if (!dashboard.childElementCount) {
    navigationRoot.innerHTML = query
      ? '<div class="empty-state">未找到匹配的站内收藏</div>'
      : '<div class="empty-state">还没有导航入口，请前往管理后台添加。</div>';
    return;
  }

  navigationRoot.append(dashboard);
}

function preferredEngine() {
  const saved = localStorage.getItem("chisa-nav-search-engine");
  return [saved, state.settings.default_search_engine].find((key) => Object.hasOwn(searchEngines, key)) || "google";
}

function positionEngineIndicator(animate = false) {
  const selected = engineTabs.querySelector('[aria-pressed="true"]');
  if (!selected) return;
  const slide = animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const left = selected.offsetLeft;
  const width = selected.offsetWidth;
  const viewport = engineTabs.clientWidth;
  const overflow = engineTabs.scrollWidth > viewport;
  engineTabs.classList.toggle("is-sliding", slide);
  engineTabs.style.setProperty("--engine-x", left + "px");
  engineTabs.style.setProperty("--engine-width", width + "px");
  if (overflow) {
    engineTabs.scrollTo({ left: left - (viewport - width) / 2, behavior: slide ? "smooth" : "instant" });
  }
}

function selectEngine(key, animate = false) {
  dismissSuggestions();
  if (state.searchEngine === "site" && key !== "site") searchInput.value = "";
  state.searchEngine = key;
  updateSiteMatches();
  for (const button of engineTabs.children) {
    button.setAttribute("aria-pressed", String(button.value === key));
  }
  positionEngineIndicator(animate);
  searchInput.placeholder = key === "site" ? "搜索站内收藏…" : `${searchEngines[key].name} 搜索…`;
}

function setupEngineTabs() {
  function activate(key, focusSearch) {
    selectEngine(key, true);
    localStorage.setItem("chisa-nav-search-engine", key);
    if (document.activeElement === searchInput) scheduleSuggestions();
    else if (focusSearch) searchInput.focus();
  }

  let gesture;
  let suppressClick = false;
  for (const [key, engine] of Object.entries(searchEngines)) {
    const button = document.createElement("button");
    button.type = "button";
    button.value = key;
    button.textContent = engine.name;
    button.addEventListener("click", (event) => {
      // 滑动松手后浏览器可能补发 click，键盘激活仍然有效。
      if (suppressClick && event.detail > 0) return;
      activate(key, true);
    });
    engineTabs.append(button);
  }
  selectEngine(preferredEngine());
  new ResizeObserver(() => positionEngineIndicator()).observe(engineTabs);

  engineTabs.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.target.setPointerCapture(event.pointerId);
  });
  engineTabs.addEventListener("pointercancel", () => { gesture = null; });
  engineTabs.addEventListener("pointerup", (event) => {
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    gesture = null;
    // 指针捕获会让拖出按钮后的松手也产生点击，避免误选起点。
    suppressClick = Math.hypot(dx, dy) > 10;
    if (Math.abs(dx) < 32 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const keys = Object.keys(searchEngines);
    const next = keys[keys.indexOf(state.searchEngine) + (dx < 0 ? 1 : -1)];
    if (next) activate(next, false);
  });
}

function applySettings() {
  const settings = state.settings;
  document.title = settings.site_title || "浅咲导航";
  document.querySelector("#siteSubtitle").textContent = settings.site_subtitle || "收藏常用网站，快速抵达";
  document.querySelector("#siteTitleFooter").textContent = settings.site_title || "浅咲导航";
  const opacity = Math.min(1, Math.max(0, Number(settings.card_opacity ?? 0.78)));
  const blur = Math.min(40, Math.max(0, Number(settings.card_blur ?? 18)));
  root.style.setProperty("--card-opacity", String(opacity));
  root.style.setProperty("--card-blur", `${blur}px`);
  if (settings.background_url) {
    root.style.setProperty("--custom-background", `url("${String(settings.background_url).replaceAll('"', '\\"')}")`);
  } else {
    root.style.removeProperty("--custom-background");
  }

  selectEngine(preferredEngine());
  if (document.activeElement === searchInput) scheduleSuggestions();
  applyTheme(localStorage.getItem("chisa-nav-theme") || settings.default_theme || "auto");
}

async function loadNavigation() {
  try {
    const response = await fetch("/api/navigation", { headers: { Accept: "application/json" } });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "加载失败");
    state.settings = data.settings || {};
    state.groups = data.groups || [];
    state.links = data.links || [];
    applySettings();
    renderNavigation(state.navigationQuery);
    updateClock();
  } catch (error) {
    navigationRoot.innerHTML = `<div class="error-card">导航内容加载失败：${escapeHtml(error.message)}</div>`;
  }
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = String(text);
  return div.innerHTML;
}

function safeHostname(value) {
  try {
    return new URL(value).hostname;
  } catch {
    return String(value || "");
  }
}

function normalizeSearchText(value) {
  return String(value || "").trim().toLocaleLowerCase("zh-CN");
}

function searchHistoryKey() {
  return `${SEARCH_HISTORY_KEY}-${state.searchEngine}`;
}

function readHistoryEntries(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter((item) => item && typeof item.query === "string")
      .map((item) => ({
        query: item.query.trim().slice(0, 200),
        count: Math.max(1, Number(item.count) || 1),
        lastUsed: Number(item.lastUsed) || 0,
      }))
      .filter((item) => item.query);
  } catch (error) {
    console.warn("读取搜索历史失败", error.name);
    return [];
  }
}

function readSearchHistory() {
  const history = readHistoryEntries(searchHistoryKey());
  if (state.searchEngine !== "google") return history;

  // 旧版的共享记录只归入 Google。保留原存储，按时间去重，避免覆盖新版记录。
  const legacy = readHistoryEntries(SEARCH_HISTORY_KEY);
  if (!legacy.length) return history;
  const seen = new Set();
  return history.concat(legacy)
    .sort((a, b) => b.lastUsed - a.lastUsed)
    .filter((item) => {
      const key = normalizeSearchText(item.query);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_SEARCH_HISTORY);
}

function rememberSearch(query) {
  const cleaned = String(query || "").trim().slice(0, 200);
  if (!cleaned) return;
  const history = readSearchHistory();
  const key = normalizeSearchText(cleaned);
  const existing = history.find((item) => normalizeSearchText(item.query) === key);
  if (existing) {
    existing.query = cleaned;
    existing.count += 1;
    existing.lastUsed = Date.now();
  } else {
    history.push({ query: cleaned, count: 1, lastUsed: Date.now() });
  }
  history.sort((a, b) => b.lastUsed - a.lastUsed || b.count - a.count);
  try {
    localStorage.setItem(searchHistoryKey(), JSON.stringify(history.slice(0, MAX_SEARCH_HISTORY)));
  } catch (error) {
    console.warn("保存搜索历史失败", error.name);
  }
}

function updateSiteMatches() {
  const query = state.searchEngine === "site" ? normalizeSearchText(searchInput.value) : "";
  if (query !== state.navigationQuery) renderNavigation(query);
}

function renderSuggestions(items) {
  if (!items.length) return closeSuggestions();
  state.suggestions = items.slice(0, MAX_SUGGESTIONS);
  state.activeSuggestionIndex = -1;
  searchInput.removeAttribute("aria-activedescendant");
  suggestionList.innerHTML = "";

  state.suggestions.forEach((item, index) => {
    const option = document.createElement("li");
    option.id = `search-suggestion-${index}`;
    option.className = "suggestion-item";
    option.dataset.index = String(index);
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");

    const iconWrap = document.createElement("span");
    iconWrap.className = "suggestion-icon";
    iconWrap.textContent = item.type === "history" ? "↶" : "⌕";

    const copy = document.createElement("span");
    copy.className = "suggestion-copy";
    const text = document.createElement("span");
    text.className = "suggestion-text";
    text.textContent = item.text;
    const detail = document.createElement("span");
    detail.className = "suggestion-detail";
    detail.textContent = item.detail;
    copy.append(text, detail);

    const action = document.createElement("span");
    action.className = "suggestion-action";
    action.textContent = searchEngines[state.searchEngine].name;

    option.append(iconWrap, copy, action);
    option.addEventListener("pointerdown", (event) => event.preventDefault());
    option.addEventListener("click", () => activateSuggestion(index));
    suggestionList.append(option);
  });

  suggestionPanel.hidden = false;
  suggestionList.scrollTop = 0;
  searchInput.setAttribute("aria-expanded", "true");
  const label = searchInput.value.trim() ? "建议" : "搜索历史";
  suggestionStatus.textContent = `找到 ${state.suggestions.length} 条${label}`;
}

function setActiveSuggestion(index) {
  if (!state.suggestions.length) return;
  cancelPendingSuggestions();
  const nextIndex = (index + state.suggestions.length) % state.suggestions.length;
  state.activeSuggestionIndex = nextIndex;
  searchInput.value = state.suggestions[nextIndex].text;
  updateSiteMatches();
  searchInput.setSelectionRange(searchInput.value.length, searchInput.value.length);
  const options = suggestionList.querySelectorAll(".suggestion-item");
  options.forEach((option, optionIndex) => {
    const active = optionIndex === nextIndex;
    option.classList.toggle("is-active", active);
    option.setAttribute("aria-selected", active ? "true" : "false");
  });
  searchInput.setAttribute("aria-activedescendant", `search-suggestion-${nextIndex}`);
  options[nextIndex]?.scrollIntoView({ block: "nearest" });
}

// 选中候选时只停请求，保留列表，避免迟到的结果打断 Tab 连续选择。
function cancelPendingSuggestions() {
  window.clearTimeout(suggestionTimer);
  suggestionController?.abort();
  suggestionController = null;
}

function dismissSuggestions() {
  cancelPendingSuggestions();
  closeSuggestions();
}

function closeSuggestions() {
  suggestionPanel.hidden = true;
  suggestionList.innerHTML = "";
  state.suggestions = [];
  state.activeSuggestionIndex = -1;
  searchInput.setAttribute("aria-expanded", "false");
  searchInput.removeAttribute("aria-activedescendant");
  suggestionStatus.textContent = "";
}

function performSearch(query) {
  const cleaned = String(query || "").trim();
  if (!cleaned) return searchInput.focus();
  rememberSearch(cleaned);
  if (state.searchEngine === "site") {
    searchInput.focus();
    return scheduleSuggestions();
  }
  dismissSuggestions();
  const engine = searchEngines[state.searchEngine];
  window.location.href = engine.url + encodeURIComponent(cleaned);
}

function activateSuggestion(index) {
  const item = state.suggestions[index];
  if (!item) return;

  searchInput.value = item.text;
  performSearch(item.text);
}

function mapOnlineSuggestionStrings(values, detail = "热门联想") {
  return values
    .filter((item) => typeof item === "string" && item.trim())
    .slice(0, MAX_SUGGESTIONS)
    .map((text) => ({ type: "online", text: text.trim(), detail }));
}

function fetchGoogleSuggestionsJsonp(query, signal) {
  return new Promise((resolve) => {
    const callbackName = `__chisaGoogleSuggest_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement("script");
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      script.remove();
      try {
        delete window[callbackName];
      } catch {
        window[callbackName] = undefined;
      }
    };

    const finish = (values) => {
      if (settled) return;
      const result = !signal.aborted
        ? mapOnlineSuggestionStrings(values, "Google 联想")
        : [];
      cleanup();
      resolve(result);
    };

    window[callbackName] = (payload) => {
      const values = Array.isArray(payload) && Array.isArray(payload[1]) ? payload[1] : [];
      finish(values);
    };

    const params = new URLSearchParams({
      client: "firefox",
      hl: "zh-CN",
      q: query,
      callback: callbackName,
    });
    script.src = `https://suggestqueries.google.com/complete/search?${params}`;
    script.async = true;
    script.referrerPolicy = "no-referrer";
    script.addEventListener("error", () => finish([]), { once: true });
    const onAbort = () => finish([]);
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = window.setTimeout(() => finish([]), 3200);
    document.head.append(script);
  });
}

async function fetchOnlineSuggestions(query, engine, signal) {
  try {
    const params = new URLSearchParams({ q: query, engine });
    const response = await fetch(`/api/suggest?${params}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
    const data = await response.json();
    if (response.ok && data.ok && Array.isArray(data.suggestions)) {
      return mapOnlineSuggestionStrings(data.suggestions);
    }
  } catch (error) {
    if (!signal.aborted) console.warn("在线联想请求失败", error.name);
  }
  return [];
}

function scheduleSuggestions() {
  cancelPendingSuggestions();
  const query = searchInput.value.trim();
  const engine = state.searchEngine;
  updateSiteMatches();
  if (!query) {
    const history = readSearchHistory().slice(0, MAX_SUGGESTIONS);
    return renderSuggestions(history.map((item) => ({ type: "history", text: item.query, detail: "搜索历史" })));
  }

  // 非空输入只显示在线关键词。没有专用联想服务的引擎不外发输入内容。
  closeSuggestions();
  if (engine === "site" || engine === "bilibili" || engine === "docker") return;

  const key = `${engine}:${query}`;
  const cached = suggestionCache.get(key);
  if (cached && cached.expires > Date.now()) return renderSuggestions(cached.items);

  suggestionTimer = window.setTimeout(async () => {
    suggestionController = new AbortController();
    const { signal } = suggestionController;
    const showResults = (items) => {
      if (signal.aborted || !items.length) return;
      cancelPendingSuggestions();
      if (suggestionCache.size >= 40) suggestionCache.delete(suggestionCache.keys().next().value);
      suggestionCache.set(key, { items, expires: Date.now() + 60_000 });
      renderSuggestions(items);
    };

    // Google 主接口慢时提前启用原有备用通道，先返回有效结果的一方取消另一方。
    let fallbackStarted = false;
    const startFallback = () => {
      if (signal.aborted || fallbackStarted || engine !== "google") return;
      fallbackStarted = true;
      fetchGoogleSuggestionsJsonp(query, signal).then(showResults);
    };
    if (engine === "google") suggestionTimer = window.setTimeout(startFallback, GOOGLE_FALLBACK_MS);
    const online = await fetchOnlineSuggestions(query, engine, signal);
    if (online.length) showResults(online);
    else startFallback();
  }, SUGGEST_DEBOUNCE_MS);
}

searchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (state.activeSuggestionIndex >= 0) {
    activateSuggestion(state.activeSuggestionIndex);
    return;
  }
  performSearch(searchInput.value);
});

searchInput.addEventListener("input", (event) => {
  if (event.isComposing) dismissSuggestions();
  else scheduleSuggestions();
});
searchInput.addEventListener("compositionend", scheduleSuggestions);
searchInput.addEventListener("focus", scheduleSuggestions);
searchInput.addEventListener("click", () => {
  if (suggestionPanel.hidden && !searchInput.value.trim()) scheduleSuggestions();
});
searchInput.addEventListener("blur", dismissSuggestions);
searchInput.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  const tab = event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey;
  if (tab || event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!state.suggestions.length) return;
    event.preventDefault();
    const backwards = event.key === "ArrowUp" || (tab && event.shiftKey);
    const current = state.activeSuggestionIndex;
    setActiveSuggestion(backwards ? (current < 0 ? -1 : current - 1) : current + 1);
  } else if (event.key === "Escape") {
    // 先关下拉，避免原生搜索框同时清空并再次弹出历史。
    if (!suggestionPanel.hidden) event.preventDefault();
    dismissSuggestions();
  }
});

themeButton?.addEventListener("click", cycleTheme);

document.addEventListener("pointerdown", (event) => {
  if (!searchInputWrap.contains(event.target) && !engineTabs.contains(event.target)) dismissSuggestions();
});

document.addEventListener("keydown", (event) => {
  if (document.body.classList.contains("clock-mode") || document.querySelector("#appearance:not([hidden])")) return;
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const target = document.activeElement;
  if (target?.isContentEditable || target?.closest('input, textarea, select, [role="textbox"]')) return;

  // 输入法和组合键由浏览器处理，只把输入焦点交给搜索框。
  if (event.key === "Process" || event.key === "Dead" || event.keyCode === 229) {
    searchInput.focus();
    return;
  }
  if (event.key.length !== 1 || event.key === " ") return;
  event.preventDefault();
  searchInput.focus();
  if (event.key === "/") return;

  // 首次按键发生在输入框外，显式插入一次，避免丢字或重复。
  searchInput.setRangeText(event.key, searchInput.selectionStart, searchInput.selectionEnd, "end");
  searchInput.dispatchEvent(new Event("input", { bubbles: true }));
});

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  const current = localStorage.getItem("chisa-nav-theme") || state.settings.default_theme || "auto";
  if (current === "auto") applyTheme("auto");
});

setupEngineTabs();
setInterval(updateClock, 30_000);
loadNavigation().then(() => import("./appearance.js"))
  .then(({ setupAppearance }) => setupAppearance(state.settings, setupGlassHighlight()))
  .catch((error) => console.warn("外观控件初始化失败", error));
