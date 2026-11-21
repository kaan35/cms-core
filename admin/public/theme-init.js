(function () {
  try {
    let t = localStorage.getItem("theme") || "dark";
    if (t === "system") {
      t = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    }
    if (t === "light") {
      document.documentElement.classList.add("light");
      document.documentElement.classList.remove("dark");
    } else {
      document.documentElement.classList.add("dark");
      document.documentElement.classList.remove("light");
    }
  } catch (_e) {
    document.documentElement.classList.add("dark");
  }
})();
