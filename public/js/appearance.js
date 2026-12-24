const root = document.documentElement;
const byId = (id) => document.getElementById(id);
const drawer = byId("appearance");
const clock = byId("clockView");
let noticeTimer;

function notify(message) {
  const notice = byId("appearanceNotice");
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 3400);
}

// 只保留当前图片。等事务提交后再替换页面背景，避免刷新后与预览不一致。
export function wallpaperStore(value) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("chisa-nav-wallpaper", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("images");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("images", value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("images");
      const request = value === undefined ? store.get("current")
        : value === null ? store.delete("current") : store.put(value, "current");
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

async function stillImage(file) {
  if (!/^image\/(jpeg|png|webp|avif)$/.test(file.type)) throw new Error("请选择 JPG、PNG、WebP 或 AVIF 图片");
  const image = await createImageBitmap(file);
  // 截取静态帧，并限制超大图片的纹理开销。
  const scale = Math.min(1, 4096 / Math.max(image.width, image.height));
  const surface = document.createElement("canvas");
  surface.width = Math.max(1, Math.round(image.width * scale));
  surface.height = Math.max(1, Math.round(image.height * scale));
  try {
    surface.getContext("2d").drawImage(image, 0, 0, surface.width, surface.height);
  } finally {
    image.close();
  }
  const blob = await new Promise(resolve => surface.toBlob(resolve, "image/webp", .94));
  if (!blob) throw new Error("图片转换失败");
  return blob;
}

function setupWallpaper() {
  const input = byId("wallpaperFile");
  const restore = byId("restoreWallpaper");
  let localUrl;
  let pending = false;

  function display(blob) {
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = blob ? URL.createObjectURL(blob) : null;
    if (localUrl) root.style.setProperty("--local-wallpaper", 'url("' + localUrl + '")');
    else root.style.removeProperty("--local-wallpaper");
    restore.disabled = !localUrl;
  }

  async function replace(file) {
    if (pending) return notify("正在处理壁纸，请稍候");
    pending = true;
    try {
      const blob = file ? await stillImage(file) : null;
      await wallpaperStore(blob);
      display(blob);
      notify(file ? "静态壁纸已保存在本机" : "已恢复默认壁纸");
    } catch (error) {
      console.warn("本地壁纸更新失败", error);
      notify("壁纸未更改，请检查图片格式和浏览器存储空间");
    } finally {
      pending = false;
    }
  }

  for (const button of document.querySelectorAll("[data-wallpaper]")) {
    button.addEventListener("click", () => input.click());
  }
  input.addEventListener("change", () => {
    if (input.files.length) replace(input.files[0]);
    input.value = "";
  });
  restore.addEventListener("click", () => replace(null));
  document.addEventListener("dragover", (event) => {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  });
  document.addEventListener("drop", (event) => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    replace(event.dataTransfer.files[0]);
  });
  restore.disabled = true;
  wallpaperStore().then(display).catch((error) => {
    console.warn("无法读取本地壁纸，使用默认图片", error);
    display(null);
  });
}

function toggleDrawer(open) {
  drawer.hidden = !open;
  byId("openAppearance").setAttribute("aria-expanded", String(open));
  if (open) byId("closeAppearance").focus({ preventScroll: true });
}

function setupClock() {
  const zoom = byId("zoom");
  const toggle = byId("toggleFullscreen");
  const timeFormat = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium", hourCycle: "h23" });
  const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" });
  let timer;
  let returnToDrawer = false;
  let stayInClock = false;

  function tick() {
    const now = new Date();
    byId("clockDate").textContent = dateFormat.format(now).replace("星期", "  星期");
    byId("clockDigits").textContent = timeFormat.format(now);
  }

  async function fullscreen() {
    try {
      stayInClock = Boolean(document.fullscreenElement);
      if (stayInClock) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch (error) {
      console.warn("浏览器全屏切换失败", error);
      notify("浏览器未允许全屏，已保留大时钟");
    }
  }

  function openClock() {
    returnToDrawer = !drawer.hidden;
    toggleDrawer(false);
    document.body.classList.add("clock-mode");
    clock.hidden = false;
    tick();
    timer = setInterval(tick, 1000);
    byId("exitClock").focus({ preventScroll: true });
    if (document.fullscreenEnabled && !document.fullscreenElement) fullscreen();
  }

  function closeClock() {
    if (clock.hidden) return;
    clearInterval(timer);
    clock.hidden = true;
    document.body.classList.remove("clock-mode");
    if (document.fullscreenElement) fullscreen();
    if (returnToDrawer) toggleDrawer(true);
    else byId("openClock").focus({ preventScroll: true });
  }

  function changeZoom(direction) {
    if (direction > 0) zoom.stepUp();
    else zoom.stepDown();
    zoom.dispatchEvent(new Event("input"));
  }

  byId("openClock").addEventListener("click", openClock);
  byId("previewClock").addEventListener("click", openClock);
  byId("exitClock").addEventListener("click", closeClock);
  byId("zoomIn").addEventListener("click", () => changeZoom(1));
  byId("zoomOut").addEventListener("click", () => changeZoom(-1));
  toggle.hidden = !document.fullscreenEnabled;
  toggle.addEventListener("click", fullscreen);
  document.addEventListener("fullscreenchange", () => {
    // 原生全屏会拦截 Esc。只有主动切换到窗口模式才继续显示大时钟。
    if (!document.fullscreenElement && !stayInClock) closeClock();
    toggle.textContent = document.fullscreenElement ? "窗口" : "全屏";
  });
  clock.addEventListener("click", (event) => {
    if (!event.target.closest(".clock-tools")) closeClock();
  });
  clock.addEventListener("wheel", (event) => {
    if (event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    changeZoom(-event.deltaY);
  }, { passive: false });
  clock.addEventListener("mousedown", (event) => {
    if (event.button !== 1 || !document.fullscreenEnabled) return;
    event.preventDefault();
    fullscreen();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!clock.hidden) closeClock();
    else if (!drawer.hidden) {
      toggleDrawer(false);
      byId("openAppearance").focus({ preventScroll: true });
    }
  });
}

// 整页共用一个柔光层。只移动渐变，不改动面板的模糊或壁纸。
export function setupGlassHighlight(shell, selector) {
  const enabled = window.matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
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
    const panel = event.target.closest(selector);
    if (!panel || event.target.closest(".suggestion-panel")) return clear();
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

export function setupAppearance(settings) {
  const setGlowStrength = setupGlassHighlight(document.querySelector(".page-shell"), ".glass, .dashboard-link-list");
  byId("openAppearance").addEventListener("click", () => toggleDrawer(drawer.hidden));
  byId("closeAppearance").addEventListener("click", () => toggleDrawer(false));
  document.addEventListener("pointerdown", (event) => {
    if (!drawer.hidden && !drawer.contains(event.target) && !event.target.closest("#openAppearance")) toggleDrawer(false);
  });

  byId("blur").value = settings.card_blur ?? 18;
  byId("opacity").value = Math.round((settings.card_opacity ?? .78) * 100);
  for (const input of drawer.querySelectorAll("input[type=range]")) {
    const key = "chisa-nav-appearance-" + input.id;
    const saved = localStorage.getItem(key);
    if (saved !== null) input.value = saved;
    function apply() {
      const value = input.value + (input.id === "blur" ? "px" : "%");
      drawer.querySelector('output[for="' + input.id + '"]').textContent = value;
      if (input.id === "dim") {
        root.style.setProperty("--wallpaper-dim", "rgb(4 10 22 / " + value + ")");
      } else if (input.id === "zoom") {
        root.style.setProperty("--clock-zoom", input.valueAsNumber / 100);
        byId("clockScale").textContent = value;
        byId("zoomIn").disabled = input.value === input.max;
        byId("zoomOut").disabled = input.value === input.min;
      } else if (input.id === "blur") {
        root.style.setProperty("--card-blur", value);
      } else if (input.id === "opacity") {
        root.style.setProperty("--card-opacity", input.valueAsNumber / 100);
      } else if (input.id === "glow") {
        setGlowStrength(input.valueAsNumber);
      }
    }
    if (input.id === "dim" && saved === null) {
      const syncDim = () => {
        if (root.style.getPropertyValue("--wallpaper-dim")) return;
        input.value = root.dataset.theme === "dark" ? 38 : 28;
        drawer.querySelector('output[for="dim"]').textContent = input.value + "%";
      };
      syncDim();
      new MutationObserver(syncDim).observe(root, { attributeFilter: ["data-theme"] });
    } else apply();
    input.addEventListener("input", () => {
      apply();
      try {
        localStorage.setItem(key, input.value);
      } catch (error) {
        console.warn("无法保存外观设置", error);
        notify("当前浏览器无法记住设置");
      }
    });
  }
  setupClock();
  setupWallpaper();
}
