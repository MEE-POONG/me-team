// Recheck publication if the browser restores this page from its back/forward cache.
window.addEventListener('pagehide', event => {
  if (event.persisted) document.querySelector('main').hidden = true;
});
window.addEventListener('pageshow', event => {
  if (event.persisted) window.location.reload();
});
