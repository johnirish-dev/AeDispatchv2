// Runs before the page is first drawn, so the sidebar starts in the state this browser saved.
// Without it the sidebar is drawn open and then slides shut when the page script has loaded.
// The key is the same one shell.js uses; storage can be blocked, so a failure leaves it open.
try {
  if (window.localStorage.getItem("aedispatch.rail") === "collapsed") document.querySelector(".app").dataset.rail = "collapsed";
} catch {
  /* the sidebar starts open */
}
