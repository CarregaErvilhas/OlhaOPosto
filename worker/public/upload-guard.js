// The form is born hidden and upload.js (a module) shows it. If that never
// happens (network, a module that fails to load, an old browser), say so
// instead of leaving a page with no form and no error. A classic script, so it
// still runs when the module does not.
(() => {
  const check = () => {
    const form = document.getElementById('upload');
    const note = document.getElementById('upload-failed');
    if (form && note && form.hidden) note.hidden = false;
  };
  // Module scripts have run (or failed) by now; the timer covers a hung fetch.
  document.addEventListener('DOMContentLoaded', check);
  setTimeout(check, 15000);
})();
