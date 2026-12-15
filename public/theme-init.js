// Runs before the page paints so the app never flashes the wrong theme.
(function () {
  var pref = "system";
  try { pref = localStorage.getItem("tp-theme") || "system"; } catch (e) {}
  var dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#1d1820" : "#FFF8EE");
})();
