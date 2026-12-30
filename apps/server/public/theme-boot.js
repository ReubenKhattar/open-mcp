(function () {
  try {
    var stored = localStorage.getItem("open-mcp-theme") || "system";
    var dark = stored === "dark" || (stored !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.dataset.theme = stored;
  } catch (e) {}
})();
