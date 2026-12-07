/*
 * Flash-free AILA theme bootstrap. Original display names remain the persisted
 * contract; data-theme selects the palette and Carbon supplies mode fallback.
 */
(function () {
  var el = document.documentElement;
  var themes = [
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
  var carbonClasses = ["cds--white", "cds--g10", "cds--g90", "cds--g100"];
  var stored = null;

  try {
    stored = localStorage.getItem("aila-theme");
  } catch (e) {
    /* disabled storage -- the default still applies */
  }

  var theme = themes[0];
  for (var i = 0; i < themes.length; i += 1) {
    if (themes[i][0] === stored) theme = themes[i];
  }
  for (var j = 0; j < carbonClasses.length; j += 1) {
    el.classList.remove(carbonClasses[j]);
  }
  el.classList.add(theme[2] === "light" ? "cds--white" : "cds--g100");
  el.classList.toggle("dark", theme[2] === "dark");
  el.setAttribute("data-theme", theme[1]);
  el.setAttribute("data-mode", theme[2]);

  try {
    localStorage.setItem("aila-theme", theme[0]);
    localStorage.setItem("aila-mode", theme[2]);
  } catch (e) {
    /* disabled storage -- attributes above still applied */
  }
})();
