// Community look of the timer: name, profile picture and background colour.
// Set once in the welcome dialog (index.html), kept in localStorage on this
// computer. A classic script in <head>, so the colour is there before the
// page paints. The page's module uses window.RaceBrand.
(() => {
  const KEY = "racetimer.brand";
  const DEFAULT_COLOR = "#b82d1e";
  const PRESETS = ["#b82d1e", "#c2611a", "#b8901e", "#1d7a46", "#137a7a", "#1f5fbf", "#5a3fc0", "#a02a7a", "#3a3f47"];

  const valid = c => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
  function load() {
    try {
      const b = JSON.parse(localStorage.getItem(KEY));
      if (b && typeof b === "object") return {
        name: typeof b.name === "string" ? b.name.slice(0, 24) : "",
        image: typeof b.image === "string" && b.image.startsWith("data:image/") ? b.image : "",
        color: valid(b.color) ? b.color : DEFAULT_COLOR,
      };
    } catch (e) {}
    return null;   // never set up: the page shows the welcome dialog
  }
  function save(b) {
    try { localStorage.setItem(KEY, JSON.stringify(b)); return true; } catch (e) { return false; }
  }

  const initials = name => (name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => [...w][0]).join("") || "RT").toUpperCase();

  // Colour first (works in <head>), the header once it exists.
  function apply(b) {
    b = b || load() || { name: "", image: "", color: DEFAULT_COLOR };
    const root = document.documentElement.style;
    root.setProperty("--brand", b.color);
    document.title = (b.name ? b.name + " " : "") + "RaceTimer";
    const avatar = document.getElementById("brandAvatar");
    if (avatar) {
      avatar.style.backgroundImage = b.image ? `url("${b.image}")` : "";
      avatar.textContent = b.image ? "" : initials(b.name);
      avatar.setAttribute("aria-label", b.name || "RaceTimer");
    }
    const name = document.getElementById("brandName");
    if (name) name.textContent = b.name ? b.name + " " : "";
    const icon = document.querySelector("link[rel=icon]");
    if (icon) { icon.href = b.image || "../favicon.svg"; icon.type = b.image ? b.image.slice(5, b.image.indexOf(";")) : "image/svg+xml"; }
  }

  // A picked file → a square picture (centre crop), small enough for localStorage.
  function readImage(file, size = 256) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const s = Math.min(img.naturalWidth, img.naturalHeight);
        const c = document.createElement("canvas");
        c.width = c.height = Math.min(size, s);
        c.getContext("2d").drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        // PNG keeps transparent logos; photos come out smaller as JPEG.
        const png = c.toDataURL("image/png");
        resolve(png.length < 180000 ? png : c.toDataURL("image/jpeg", 0.9));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
      img.src = url;
    });
  }

  window.RaceBrand = { load, save, apply, readImage, initials, PRESETS, DEFAULT_COLOR };
  apply();
})();
