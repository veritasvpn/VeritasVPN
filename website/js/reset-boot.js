// Runs before first paint on the reset-password pages (EN + ES). Marks the page as "missing"
// when the URL has no #token, so the no-token layout is used from the start and nothing shifts
// when reset-password.js hides the form. Fragment only, like reset-password.js.
(function () {
  var hash = (location.hash || "").replace(/^#/, "");
  var token = hash.indexOf("token=") === 0 ? hash.slice(6) : (new URLSearchParams(hash).get("token") || "");
  if (!token) document.documentElement.setAttribute("data-pp-reset", "missing");
})();
