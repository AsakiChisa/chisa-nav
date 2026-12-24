// V2 来源 yinyues2/liquid-glass-newtab @ d3ea033，许可见 public/vendor。
const root = document.documentElement;
const canvas = document.querySelector("#glassCanvas");
const tabs = document.querySelector("#engineTabs");
const controls = ".home-tools button, .engine-tabs [aria-pressed=true], .search-panel button, .link-card";

function visibleButtons() {
  const clock = document.body.classList.contains("clock-mode");
  const buttons = document.querySelectorAll(clock ? ".clock-tools button" : controls);
  const clip = tabs.getBoundingClientRect();
  const shapes = [];
  for (const button of buttons) {
    const rect = button.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= canvas.clientHeight) continue;
    // 窄屏横滑时不能把被裁掉的引擎按钮画到胶囊外。
    if (tabs.contains(button) && (rect.left < clip.left || rect.right > clip.right)) continue;
    shapes.push({
      x: rect.left, y: rect.top, w: rect.width, h: rect.height,
      radius: parseFloat(getComputedStyle(button).borderTopLeftRadius),
      shape: button.classList.contains("link-card") ? "rect" : "pill",
      tintTone: "dark",
    });
  }
  return shapes;
}

export function createButtonGlass(settings) {
  let glass;
  let frame = 0;
  let currentSource;
  let ready = false;
  const bend = document.querySelector("#bend");
  const frost = document.querySelector("#frost");
  const shine = document.querySelector("#shine");

  function showGlass(active) {
    root.classList.toggle("has-glass", active);
    document.querySelector("#glassStatus").hidden = active;
    bend.disabled = shine.disabled = !active;
  }

  function render() {
    frame = 0;
    if (!ready || document.hidden || glass.renderer.lost) return;
    const strength = bend.valueAsNumber / 100;
    const softness = frost.valueAsNumber / 100;
    const light = shine.valueAsNumber / 100;
    try {
      glass.setMaterial({
        refraction: 4 * strength, edgeReach: .24 * strength, edgeWidth: .21,
        dispersion: 1.25 * strength, frost: .35 * softness, backdropBlur: 9 * softness,
        tint: .2 * (settings.card_opacity ?? .78) + .32 * softness,
        rim: .9 * light, reflection: .92 * light, highlight: 1.05 * light,
        hairline: 1.5 * light, echo: .25 * strength,
      }, false);
      glass.setElements(visibleButtons(), false);
      const pixels = canvas.clientWidth * canvas.clientHeight;
      glass.render({ dpr: Math.min(devicePixelRatio, 1.5, Math.sqrt(3600000 / pixels)) });
      showGlass(true);
    } catch (error) {
      ready = false;
      showGlass(false);
      console.warn("按钮玻璃渲染失败，已使用兼容样式", error);
    }
  }

  // 所有按钮共用一层透明画布，滚动和调节合并到下一帧，静止时不循环绘制。
  function refresh() {
    if (ready && !frame && !document.hidden) frame = requestAnimationFrame(render);
  }

  async function setWallpaper(url) {
    ready = false;
    currentSource = url;
    showGlass(false);
    if (!window.WebGL2RenderingContext) return;
    try {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.src = url;
      const [{ LiquidGlassWebGLV2 }] = await Promise.all([
        import("../vendor/liquid-glass/v2.js"), image.decode(),
      ]);
      if (currentSource !== url) return;
      glass ??= new LiquidGlassWebGLV2(canvas, {
        compositeMode: "overlay", autoResize: false, autoStart: false,
        onContextLost: () => showGlass(false), onContextRestored: refresh,
      });
      glass.setBackdrop(image, { update: "static", shouldRender: false, autoStart: false });
      ready = true;
      refresh();
    } catch (error) {
      if (currentSource === url) console.warn("无法读取壁纸或启用 WebGL2，保留兼容样式", error);
    }
  }

  const resize = new ResizeObserver(refresh);
  for (const item of document.querySelectorAll(".page-shell, .hero, .engine-bar, .search-panel, .clock-tools, #navigationRoot")) {
    resize.observe(item);
  }
  const mutations = new MutationObserver(refresh);
  mutations.observe(tabs, { subtree: true, childList: true, attributeFilter: ["aria-pressed"] });
  mutations.observe(document.querySelector("#navigationRoot"), { childList: true });
  window.addEventListener("resize", refresh);
  window.addEventListener("scroll", refresh, { passive: true });
  tabs.addEventListener("scroll", refresh, { passive: true });
  document.addEventListener("visibilitychange", refresh);
  return { setWallpaper, refresh };
}
