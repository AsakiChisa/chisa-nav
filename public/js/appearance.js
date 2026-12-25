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

function readResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// 图片处理在事务外完成。事务内只等待 IndexedDB 请求，提交成功后再更新界面。
async function withWallpapers(mode, action) {
  const open = indexedDB.open("chisa-nav-wallpaper", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("images");
  const db = await readResult(open);
  const tx = db.transaction("images", mode);
  db.close();
  const committed = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("壁纸存储操作已取消"));
  });
  async function run() {
    try {
      return await action(tx.objectStore("images"));
    } catch (error) {
      if (!tx.error) tx.abort();
      throw error;
    }
  }
  const [result] = await Promise.all([run(), committed]);
  return result;
}

// current 保存内置 File 或上传图的 ID。图库只读预览，后台仍通过 wallpaperStore 取得当前图片。
async function readCurrent(store) {
  const current = await readResult(store.get("current"));
  if (typeof current === "string") {
    return { id: current, blob: await readResult(store.get("image:" + current)) };
  }
  return { blob: current };
}

export async function wallpaperStore() {
  const { blob } = await withWallpapers("readonly", readCurrent);
  return blob;
}

function saveUpload(store, name, blob, thumbnail) {
  const id = Date.now() + "-" + crypto.getRandomValues(new Uint32Array(2)).join("-");
  store.add(blob, "image:" + id);
  store.add({ id, name, thumbnail }, "preview:" + id);
  store.put(id, "current");
  return { id, blob };
}

function encodeWallpaper(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error("图片转换失败"));
    }, "image/webp", quality);
  });
}

async function stillImage(file) {
  if (!/^image\/(jpeg|png|webp|avif)$/.test(file.type)) throw new Error("请选择 JPG、PNG、WebP 或 AVIF 图片");
  const image = await createImageBitmap(file);
  // 复用同一静态帧生成背景和缩略图，避免打开图库时同时解码多张大图。
  const surface = document.createElement("canvas");
  function draw(maxSize) {
    const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
    surface.width = Math.max(1, Math.round(image.width * scale));
    surface.height = Math.max(1, Math.round(image.height * scale));
    surface.getContext("2d").drawImage(image, 0, 0, surface.width, surface.height);
  }
  try {
    draw(4096);
    const blob = await encodeWallpaper(surface, .94);
    if (Math.max(image.width, image.height) <= 480) return { blob, thumbnail: blob };
    draw(480);
    return { blob, thumbnail: await encodeWallpaper(surface, .82) };
  } finally {
    image.close();
  }
}

async function presetImage(id) {
  const name = id + ".webp";
  const response = await fetch("/wallpapers/" + name, { mode: "same-origin" });
  if (!response.ok) throw new Error("加载壁纸失败：" + response.status);
  const blob = await response.blob();
  // 先验证可解码，再用文件名标记预设。File 兼容管理后台原有的 Blob 读取逻辑。
  const image = await createImageBitmap(blob);
  image.close();
  return new File([blob], name, { type: blob.type });
}

function setupWallpaper(defaultUrl) {
  const input = byId("wallpaperFile");
  const restore = byId("restoreWallpaper");
  const picker = byId("wallpaperPicker");
  const status = byId("wallpaperStatus");
  const presets = byId("wallpaperGrid").querySelectorAll("[data-preset]");
  const gallery = byId("myWallpapers");
  const grid = byId("uploadGrid");
  let localUrl;
  let activeId;
  let pending = false;

  function display({ id, blob }) {
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = blob ? URL.createObjectURL(blob) : null;
    if (localUrl) root.style.setProperty("--local-wallpaper", 'url("' + localUrl + '")');
    else root.style.removeProperty("--local-wallpaper");
    activeId = id;
    for (const choice of grid.querySelectorAll("[data-upload-id]")) {
      choice.setAttribute("aria-pressed", String(choice.dataset.uploadId === id));
    }
    restore.disabled = !localUrl;
    for (const button of presets) {
      const preset = button.dataset.preset;
      button.setAttribute("aria-pressed", String(blob ? blob.name === preset + ".webp" : preset === "default"));
    }
  }

  function report(message) {
    if (picker.open) status.textContent = message;
    else notify(message);
  }

  async function replace({ file, preset, uploadId }) {
    if (pending) return report("正在处理壁纸，请稍候");
    pending = true;
    status.textContent = "正在切换壁纸…";
    try {
      await ready;
      const upload = file && await stillImage(file);
      const builtin = preset && preset !== "default" ? await presetImage(preset) : null;
      const selected = await withWallpapers("readwrite", async store => {
        if (upload) return saveUpload(store, file.name, upload.blob, upload.thumbnail);
        if (uploadId) {
          const blob = await readResult(store.get("image:" + uploadId));
          if (!blob) throw new Error("找不到本地壁纸");
          store.put(uploadId, "current");
          return { id: uploadId, blob };
        }
        if (builtin) store.put(builtin, "current");
        else store.delete("current");
        return { blob: builtin };
      });
      display(selected);
      picker.close();
      notify(selected.blob ? "静态壁纸已保存在本机" : "已恢复默认壁纸");
    } catch (error) {
      console.warn("本地壁纸更新失败", error);
      report("壁纸未更改，请检查图片、网络或浏览器存储空间");
    } finally {
      pending = false;
    }
  }

  async function removeUpload({ id, name }, item) {
    if (pending) return report("正在处理壁纸，请稍候");
    const hint = id === activeId ? "删除后将恢复默认壁纸。" : "";
    if (!window.confirm("从本机删除壁纸「" + name + "」？" + hint)) return;
    pending = true;
    try {
      // 在同一事务内判断当前选择，避免同时打开多个标签页时误清除其他壁纸。
      const current = await withWallpapers("readwrite", async store => {
        const selected = await readCurrent(store);
        store.delete("image:" + id);
        store.delete("preview:" + id);
        if (selected.id !== id) return selected;
        store.delete("current");
        return {};
      });
      display(current);
      URL.revokeObjectURL(item.querySelector("img").src);
      item.remove();
      gallery.hidden = !grid.childElementCount;
      status.textContent = "";
    } catch (error) {
      console.warn("删除本地壁纸失败", error);
      report("壁纸删除失败，请重试");
    } finally {
      pending = false;
    }
  }

  function addUpload(upload) {
    const item = document.createElement("div");
    item.className = "wallpaper-item";
    const choice = document.createElement("button");
    choice.type = "button";
    choice.className = "wallpaper-choice";
    choice.dataset.uploadId = upload.id;
    choice.setAttribute("aria-pressed", String(activeId === upload.id));
    const image = document.createElement("img");
    image.alt = "";
    image.loading = "lazy";
    image.src = URL.createObjectURL(upload.thumbnail);
    const label = document.createElement("span");
    label.textContent = upload.name;
    choice.append(image, label);
    choice.addEventListener("click", () => replace({ uploadId: upload.id }));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-wallpaper";
    remove.title = "删除壁纸";
    remove.setAttribute("aria-label", "删除 " + upload.name);
    remove.textContent = "×";
    remove.addEventListener("click", () => removeUpload(upload, item));
    item.append(choice, remove);
    grid.append(item);
  }

  function clearUploads() {
    for (const image of grid.querySelectorAll("img")) URL.revokeObjectURL(image.src);
    grid.replaceChildren();
    gallery.hidden = true;
  }

  async function openPicker() {
    for (const button of presets) {
      const image = button.querySelector("img");
      if (!image.src) image.src = button.dataset.preset === "default" && defaultUrl ? defaultUrl : image.dataset.src;
    }
    status.textContent = pending ? "正在切换壁纸…" : "";
    picker.showModal();
    try {
      await ready;
      const previews = await withWallpapers("readonly", store =>
        readResult(store.getAll(IDBKeyRange.bound("preview:", "preview:\uffff"))));
      if (!picker.open) return;
      clearUploads();
      for (const preview of previews.reverse()) addUpload(preview);
      gallery.hidden = !previews.length;
    } catch (error) {
      console.warn("读取本地壁纸列表失败", error);
      report("无法读取已上传的壁纸，请检查浏览器存储权限");
    }
  }

  picker.addEventListener("close", clearUploads);
  for (const button of document.querySelectorAll("[data-wallpaper]")) {
    button.addEventListener("click", openPicker);
  }
  for (const button of presets) {
    button.addEventListener("click", () => {
      if (button.getAttribute("aria-pressed") === "true" && !pending) return picker.close();
      replace({ preset: button.dataset.preset });
    });
  }
  // 弹窗内的按键和点击不触发首页搜索，也不关闭底层的调节面板或时钟。
  picker.addEventListener("keydown", (event) => event.stopPropagation());
  picker.addEventListener("pointerdown", (event) => event.stopPropagation());
  picker.addEventListener("click", (event) => {
    if (event.target === picker) picker.close();
  });
  byId("closeWallpaper").addEventListener("click", () => picker.close());
  byId("uploadWallpaper").addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    if (input.files.length) replace({ file: input.files[0] });
    input.value = "";
  });
  restore.addEventListener("click", () => replace({ preset: "default" }));
  document.addEventListener("dragover", (event) => {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  });
  document.addEventListener("drop", (event) => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    replace({ file: event.dataTransfer.files[0] });
  });
  restore.disabled = true;
  const ready = withWallpapers("readwrite", async store => {
    const selected = await readCurrent(store);
    // 旧版上传图是无文件名的 Blob，内置图是 File。首次使用时保留尚未被覆盖的上传图。
    const { id, blob } = selected;
    if (blob && !id && !blob.name) {
      // 先显示旧图，即使转存失败也保留原来的背景。
      display(selected);
      return saveUpload(store, "原有壁纸", blob, blob);
    }
    return selected;
  }).then(display);
  // 保留 ready 的失败状态，防止后续切换覆盖未转存的旧图。
  ready.catch((error) => {
    console.warn("初始化本地壁纸失败", error);
    report("本地壁纸暂不可用，请检查浏览器存储空间后刷新");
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
    // 浏览器可能拦截 Esc 直接退出全屏，此时也只关闭最上层的壁纸选择框。
    if (!document.fullscreenElement && !stayInClock) {
      const picker = byId("wallpaperPicker");
      if (picker.open) picker.close();
      else closeClock();
    }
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
  setupWallpaper(settings.background_url);
}
