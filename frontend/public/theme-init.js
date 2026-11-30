/*
 * Apply the persisted theme before first paint. This external script satisfies
 * CSP and mirrors the registry in src/theme.ts without importing the bundle.
 */
(function () {
  var themes = [
    ["Sentinel Ops", "sentinel-ops", "dark"],
    ["Midnight Cloud 8", "midnight-cloud-8", "dark"],
    ["Frutiger Aero", "frutiger-aero", "light"],
    ["Synthwave", "synthwave", "dark"],
    ["Vaporwave", "vaporwave", "dark"],
    ["PlayStation 1", "playstation-1", "light"],
    ["PlayStation 2", "playstation-2", "dark"],
    ["Cyberpunk 2077", "cyberpunk-2077", "dark"],
    ["The Matrix", "the-matrix", "dark"],
    ["Truman Show", "truman-show", "light"],
    ["Half-Life 1", "half-life-1", "dark"],
    ["Y2K Fever", "y2k-fever", "light"],
    ["Vendetta", "vendetta", "dark"],
  ];
  var migrationKey = "aila-theme-migration";
  var migrationValue = "sentinel-ops";
  var stored = null;
  var migrationDone = false;

  try {
    stored = localStorage.getItem("aila-theme");
    migrationDone = localStorage.getItem(migrationKey) === migrationValue;
  } catch (e) {
    /* Storage can be unavailable; the default still applies to this page. */
  }

  function slugify(value) {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  var storedSlug = stored ? slugify(stored) : "";
  var selected = themes[0];
  if (migrationDone || storedSlug !== "midnight-cloud-8") {
    for (var i = 1; i < themes.length; i += 1) {
      if (themes[i][1] === storedSlug) {
        selected = themes[i];
        break;
      }
    }
  }

  var el = document.documentElement;
  el.setAttribute("data-theme", selected[1]);
  el.setAttribute("data-mode", selected[2]);
  el.classList.toggle("dark", selected[2] === "dark");

  try {
    localStorage.setItem("aila-theme", selected[0]);
    localStorage.setItem("aila-mode", selected[2]);
    localStorage.setItem(migrationKey, migrationValue);
  } catch (e) {
    /* The attributes above still provide the selected theme for this page. */
  }
})();
