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
const SUGGEST_DEBOUNCE_MS = 180;

const state = {
  settings: {},
  groups: [],
  links: [],
  suggestions: [],
  activeSuggestionIndex: -1,
  suggestionRequestId: 0,
  searchEngine: "google",
  activeCategory: localStorage.getItem("chisa-nav-active-category") || "all",
};

const root = document.documentElement;
const navigationRoot = document.querySelector("#navigationRoot");
const categoryBar = document.querySelector("#categoryBar");
const categoryTabs = document.querySelector("#categoryTabs");
const searchForm = document.querySelector("#searchForm");
const searchInput = document.querySelector("#searchInput");
const engineTabs = document.querySelector("#engineTabs");
const searchInputWrap = document.querySelector("#searchInputWrap");
const suggestionList = document.querySelector("#suggestionList");
const suggestionStatus = document.querySelector("#suggestionStatus");
const themeButton = document.querySelector("#themeButton");
let suggestionTimer = null;

// 共用一张位移图。红、绿通道分别控制横纵采样，中心不偏移，边缘向内折射。
function setupGlassFilter() {
  if (!CSS.supports("backdrop-filter", "url(#glass-refraction)")) return;

  const map = document.createElement("canvas");
  map.width = 512;
  map.height = 128;
  const context = map.getContext("2d");
  if (!context) return;
  const pixels = context.createImageData(map.width, map.height);
  function displacement(distance) {
    const t = Math.max(0, 1 - distance / 14);
    return 128 * t * t;
  }
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const i = (y * map.width + x) * 4;
      pixels.data[i] = 128 + displacement(x) - displacement(map.width - 1 - x);
      pixels.data[i + 1] = 128 + displacement(y) - displacement(map.height - 1 - y);
      pixels.data[i + 3] = 255;
    }
  }
  context.putImageData(pixels, 0, 0);
  document.body.insertAdjacentHTML("afterbegin", `
    <svg width="0" height="0" aria-hidden="true" style="position:absolute">
      <filter id="glass-refraction" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
        <feImage href="${map.toDataURL()}" width="100%" height="100%" preserveAspectRatio="none" result="map"/>
        <feDisplacementMap in="SourceGraphic" in2="map" scale="28" xChannelSelector="R" yChannelSelector="G"/>
      </filter>
    </svg>`);
  root.style.setProperty("--refraction", "url(#glass-refraction)");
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

function visibleGroupsWithLinks() {
  return state.groups.filter((group) =>
    state.links.some((link) => Number(link.group_id) === Number(group.id)),
  );
}

function categoryKey(groupId) {
  return `group:${Number(groupId)}`;
}

function displayGroupName(group) {
  const name = String(group?.name || "").trim();
  if (["常用网站", "常用网址", "常用链接"].includes(name)) return "常用";
  return name || "未命名";
}

function resolveActiveCategory(groups) {
  const valid = new Set(["all", ...groups.map((group) => categoryKey(group.id))]);
  if (!valid.has(state.activeCategory)) state.activeCategory = "all";
}

function renderCategoryTabs() {
  const groups = visibleGroupsWithLinks();
  resolveActiveCategory(groups);
  categoryTabs.innerHTML = "";

  if (!groups.length) {
    categoryBar.hidden = true;
    return;
  }

  const items = [
    { key: "all", label: "全部", count: state.links.length },
    ...groups.map((group) => ({
      key: categoryKey(group.id),
      label: displayGroupName(group),
      count: state.links.filter((link) => Number(link.group_id) === Number(group.id)).length,
    })),
  ];

  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "category-tab";
    button.dataset.category = item.key;
    button.setAttribute("role", "tab");
    const active = item.key === state.activeCategory;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
    button.innerHTML = `<span>${escapeHtml(item.label)}</span><small>${item.count}</small>`;
    button.addEventListener("click", () => {
      state.activeCategory = item.key;
      localStorage.setItem("chisa-nav-active-category", item.key);
      renderCategoryTabs();
      renderNavigation();
      categoryTabs.querySelector(".category-tab.is-active")?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
        inline: "center",
      });
    });
    categoryTabs.append(button);
  }

  categoryBar.hidden = false;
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

function renderDashboardGroup(group, links, template, { single = false } = {}) {
  const section = document.createElement("section");
  section.className = `dashboard-group${single ? " is-single" : ""}`;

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

function renderNavigation() {
  navigationRoot.innerHTML = "";
  const groups = visibleGroupsWithLinks();

  if (!groups.length) {
    categoryBar.hidden = true;
    navigationRoot.innerHTML = '<div class="empty-state">还没有导航入口，请前往管理后台添加。</div>';
    return;
  }

  resolveActiveCategory(groups);
  const template = document.querySelector("#linkCardTemplate");
  const selectedGroupId = state.activeCategory.startsWith("group:")
    ? Number(state.activeCategory.split(":")[1])
    : null;

  const dashboard = document.createElement("div");
  dashboard.className = `dashboard-grid${selectedGroupId ? " is-filtered" : ""}`;

  if (selectedGroupId) {
    const group = groups.find((item) => Number(item.id) === selectedGroupId);
    const links = state.links.filter((link) => Number(link.group_id) === selectedGroupId);
    if (group) dashboard.append(renderDashboardGroup(group, links, template, { single: true }));
  } else {
    for (const group of groups) {
      const links = state.links.filter((link) => Number(link.group_id) === Number(group.id));
      if (!links.length) continue;
      dashboard.append(renderDashboardGroup(group, links, template));
    }
  }

  navigationRoot.append(dashboard);
}

function preferredEngine() {
  const saved = localStorage.getItem("chisa-nav-search-engine");
  return [saved, state.settings.default_search_engine].find((key) => Object.hasOwn(searchEngines, key)) || "google";
}

function selectEngine(key) {
  dismissSuggestions();
  state.searchEngine = key;
  for (const button of engineTabs.children) {
    button.setAttribute("aria-pressed", String(button.value === key));
  }
  const selected = engineTabs.querySelector('[aria-pressed="true"]');
  engineTabs.scrollLeft = selected.offsetLeft - (engineTabs.clientWidth - selected.offsetWidth) / 2;
  searchInput.placeholder = key === "site" ? "搜索站内收藏…" : `${searchEngines[key].name} 搜索…`;
}

function setupEngineTabs() {
  for (const [key, engine] of Object.entries(searchEngines)) {
    const button = document.createElement("button");
    button.type = "button";
    button.value = key;
    button.textContent = engine.name;
    button.addEventListener("click", () => {
      selectEngine(key);
      localStorage.setItem("chisa-nav-search-engine", key);
      if (document.activeElement === searchInput) scheduleSuggestions();
      else searchInput.focus();
    });
    engineTabs.append(button);
  }
  selectEngine(preferredEngine());
}

function applySettings() {
  const settings = state.settings;
  document.title = settings.site_title || "浅咲导航";
  document.querySelector("#siteSubtitle").textContent = settings.site_subtitle || "收藏常用网站，快速抵达";
  document.querySelector("#siteTitleFooter").textContent = settings.site_title || "浅咲导航";
  const opacity = Math.min(1, Math.max(0.2, Number(settings.card_opacity ?? 0.78)));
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
    renderCategoryTabs();
    renderNavigation();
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

// 站内记录单独保存，避免私有收藏关键词混入外部搜索历史。
function searchHistoryKey() {
  return state.searchEngine === "site" ? `${SEARCH_HISTORY_KEY}-site` : SEARCH_HISTORY_KEY;
}

function readSearchHistory() {
  try {
    const value = JSON.parse(localStorage.getItem(searchHistoryKey()) || "[]");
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

function localLinkSuggestions(query, limit = 6) {
  const normalized = normalizeSearchText(query);
  if (!normalized) return [];

  return state.links
    .map((link) => {
      const title = normalizeSearchText(link.title);
      const description = normalizeSearchText(link.description);
      const hostname = normalizeSearchText(safeHostname(link.url));
      const fullUrl = normalizeSearchText(link.url);
      let score = Number.POSITIVE_INFINITY;

      if (title === normalized) score = 0;
      else if (title.startsWith(normalized)) score = 5;
      else if (hostname.startsWith(normalized)) score = 9;
      else if (title.includes(normalized)) score = 13;
      else if (hostname.includes(normalized)) score = 17;
      else if (description.includes(normalized)) score = 22;
      else if (fullUrl.includes(normalized)) score = 26;

      return { link, score };
    })
    .filter((item) => Number.isFinite(item.score))
    .sort((a, b) => a.score - b.score || Number(a.link.sort_order || 0) - Number(b.link.sort_order || 0))
    .slice(0, limit)
    .map(({ link }) => ({
      type: "link",
      text: link.title,
      detail: safeHostname(link.url),
      url: link.url,
      iconUrl: faviconFor(link),
      openInNewTab: Number(link.open_in_new_tab) === 1,
    }));
}

function historySuggestions(query) {
  const normalized = normalizeSearchText(query);
  const history = readSearchHistory();
  if (!normalized) {
    return history.slice(0, MAX_SUGGESTIONS)
      .map((item) => ({ type: "history", text: item.query, detail: "搜索历史" }));
  }

  return history
    .map((item) => {
      const value = normalizeSearchText(item.query);
      let score = Number.POSITIVE_INFINITY;
      if (value === normalized) score = 0;
      else if (value.startsWith(normalized)) score = 5;
      else if (value.includes(normalized)) score = 15;
      return { ...item, score };
    })
    .filter((item) => Number.isFinite(item.score))
    .sort((a, b) => a.score - b.score || b.count - a.count || b.lastUsed - a.lastUsed)
    .slice(0, 6)
    .map((item) => ({ type: "history", text: item.query, detail: "搜索历史" }));
}

function mergeSuggestions(...groups) {
  const seen = new Set();
  const merged = [];

  for (const group of groups) {
    for (const item of group) {
      const primaryKey = normalizeSearchText(item.type === "link" ? `link:${item.url}` : `query:${item.text}`);
      const textKey = normalizeSearchText(`query:${item.text}`);
      if (!primaryKey || seen.has(primaryKey) || seen.has(textKey)) continue;
      seen.add(primaryKey);
      seen.add(textKey);
      merged.push(item);
      if (merged.length >= MAX_SUGGESTIONS) return merged;
    }
  }
  return merged;
}

function suggestionIcon(item) {
  if (item.type === "link") return "↗";
  if (item.type === "history") return "↶";
  return "⌕";
}

function renderSuggestions(items) {
  const siteSearch = state.searchEngine === "site";
  state.suggestions = siteSearch ? items : items.slice(0, MAX_SUGGESTIONS);
  state.activeSuggestionIndex = -1;
  searchInput.removeAttribute("aria-activedescendant");
  suggestionList.innerHTML = "";

  if (!state.suggestions.length && (!siteSearch || !searchInput.value.trim())) {
    closeSuggestions();
    return;
  }

  if (!state.suggestions.length) {
    const empty = document.createElement("li");
    empty.className = "suggestion-empty";
    empty.setAttribute("role", "presentation");
    empty.textContent = "未找到匹配的站内收藏";
    suggestionList.append(empty);
  }

  state.suggestions.forEach((item, index) => {
    const option = document.createElement("li");
    option.id = `search-suggestion-${index}`;
    option.className = "suggestion-item";
    option.dataset.index = String(index);
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");

    const iconWrap = document.createElement("span");
    iconWrap.className = "suggestion-icon";
    if (item.type === "link" && item.iconUrl) {
      const image = document.createElement("img");
      image.src = item.iconUrl;
      image.alt = "";
      image.addEventListener("error", () => {
        image.remove();
        iconWrap.textContent = suggestionIcon(item);
      }, { once: true });
      iconWrap.append(image);
    } else {
      iconWrap.textContent = suggestionIcon(item);
    }

    const copy = document.createElement("span");
    copy.className = "suggestion-copy";
    const text = document.createElement("span");
    text.className = "suggestion-text";
    text.textContent = item.text;
    const detail = document.createElement("span");
    detail.className = "suggestion-detail";
    detail.textContent = item.type === "link" ? `快捷入口 · ${item.detail || ""}` : item.detail || "搜索建议";
    copy.append(text, detail);

    const action = document.createElement("span");
    action.className = "suggestion-action";
    action.textContent = item.type === "link" ? "打开" : searchEngines[state.searchEngine].name;

    option.append(iconWrap, copy, action);
    option.addEventListener("pointerdown", (event) => event.preventDefault());
    option.addEventListener("click", () => activateSuggestion(index));
    option.addEventListener("mousemove", () => setActiveSuggestion(index));
    suggestionList.append(option);
  });

  suggestionList.hidden = false;
  searchInput.setAttribute("aria-expanded", "true");
  const label = searchInput.value.trim() ? "建议" : "搜索历史";
  suggestionStatus.textContent = `找到 ${state.suggestions.length} 条${label}`;
}

function setActiveSuggestion(index) {
  if (!state.suggestions.length) return;
  const nextIndex = (index + state.suggestions.length) % state.suggestions.length;
  state.activeSuggestionIndex = nextIndex;
  const options = suggestionList.querySelectorAll(".suggestion-item");
  options.forEach((option, optionIndex) => {
    const active = optionIndex === nextIndex;
    option.classList.toggle("is-active", active);
    option.setAttribute("aria-selected", active ? "true" : "false");
  });
  searchInput.setAttribute("aria-activedescendant", `search-suggestion-${nextIndex}`);
  options[nextIndex]?.scrollIntoView({ block: "nearest" });
}

// 主动关闭或切换引擎时，让待执行的计时器和未返回的联想结果一起失效。
function dismissSuggestions() {
  window.clearTimeout(suggestionTimer);
  state.suggestionRequestId++;
  closeSuggestions();
}

function closeSuggestions() {
  suggestionList.hidden = true;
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
    window.clearTimeout(suggestionTimer);
    return updateSuggestions();
  }
  dismissSuggestions();
  const engine = searchEngines[state.searchEngine];
  window.location.href = engine.url + encodeURIComponent(cleaned);
}

function activateSuggestion(index) {
  const item = state.suggestions[index];
  if (!item) return;

  if (item.type === "link" && item.url) {
    dismissSuggestions();
    if (item.openInNewTab) {
      window.open(item.url, "_blank", "noopener,noreferrer");
      searchInput.select();
    } else {
      window.location.href = item.url;
    }
    return;
  }

  searchInput.value = item.text;
  performSearch(item.text);
}

function mapOnlineSuggestionStrings(values, detail = "热门联想") {
  return values
    .filter((item) => typeof item === "string" && item.trim())
    .slice(0, MAX_SUGGESTIONS)
    .map((text) => ({ type: "online", text: text.trim(), detail }));
}

function fetchGoogleSuggestionsJsonp(query, requestId) {
  return new Promise((resolve) => {
    const callbackName = `__chisaGoogleSuggest_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement("script");
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      script.remove();
      try {
        delete window[callbackName];
      } catch {
        window[callbackName] = undefined;
      }
    };

    const finish = (values) => {
      if (settled) return;
      const result = requestId === state.suggestionRequestId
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
    document.head.append(script);

    const timer = window.setTimeout(() => finish([]), 3200);
  });
}

async function fetchOnlineSuggestions(query, requestId) {
  try {
    const params = new URLSearchParams({ q: query, engine: state.searchEngine });
    const response = await fetch(`/api/suggest?${params}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    const data = await response.json();
    if (requestId !== state.suggestionRequestId) return [];
    if (response.ok && data.ok && Array.isArray(data.suggestions) && data.suggestions.length) {
      return mapOnlineSuggestionStrings(data.suggestions);
    }
  } catch {
    // 同源 Worker 联想接口不可用时，Google 模式继续使用浏览器 JSONP 兜底。
  }

  if (requestId === state.suggestionRequestId && state.searchEngine === "google") {
    return fetchGoogleSuggestionsJsonp(query, requestId);
  }
  return [];
}

async function updateSuggestions() {
  const query = searchInput.value.trim();
  const requestId = ++state.suggestionRequestId;
  if (!query) {
    renderSuggestions(historySuggestions(""));
    return;
  }

  if (state.searchEngine === "site") {
    renderSuggestions(localLinkSuggestions(query, state.links.length));
    return;
  }
  const links = localLinkSuggestions(query);
  const history = historySuggestions(query);
  renderSuggestions(mergeSuggestions(links, history));
  if (state.searchEngine === "bilibili" || state.searchEngine === "docker") return;

  const online = await fetchOnlineSuggestions(query, requestId);
  if (requestId !== state.suggestionRequestId || searchInput.value.trim() !== query) return;
  renderSuggestions(mergeSuggestions(links, history, online));
}

function scheduleSuggestions() {
  dismissSuggestions();
  if (!searchInput.value.trim()) return updateSuggestions();
  suggestionTimer = window.setTimeout(updateSuggestions, SUGGEST_DEBOUNCE_MS);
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
  if (suggestionList.hidden && !searchInput.value.trim()) scheduleSuggestions();
});
searchInput.addEventListener("blur", dismissSuggestions);
searchInput.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "ArrowDown") {
    if (!state.suggestions.length) return;
    event.preventDefault();
    setActiveSuggestion(state.activeSuggestionIndex + 1);
  } else if (event.key === "ArrowUp") {
    if (!state.suggestions.length) return;
    event.preventDefault();
    setActiveSuggestion(state.activeSuggestionIndex <= 0 ? state.suggestions.length - 1 : state.activeSuggestionIndex - 1);
  } else if (event.key === "Escape") {
    // 先关下拉，避免原生搜索框同时清空并再次弹出历史。
    if (!suggestionList.hidden) event.preventDefault();
    dismissSuggestions();
  }
});

themeButton?.addEventListener("click", cycleTheme);

document.addEventListener("pointerdown", (event) => {
  if (!searchInputWrap.contains(event.target) && !engineTabs.contains(event.target)) dismissSuggestions();
});

document.addEventListener("keydown", (event) => {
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
loadNavigation();

// 部分隐私设置会阻止读取画布，此时保留 CSS 玻璃效果。
try {
  setupGlassFilter();
} catch (error) {
  console.warn("玻璃折射初始化失败，已使用基础玻璃样式", error);
}
