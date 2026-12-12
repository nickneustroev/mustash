// Restore the theme before the stylesheet and Vue load.
try {
  document.documentElement.classList.toggle("dark", localStorage.getItem("mustash.theme") !== "light");
} catch {
  // Keep the default dark theme if storage is unavailable.
}
