// Recheck publication if the browser restores this page from its back/forward cache.
window.addEventListener('pagehide', event => {
  if (event.persisted) document.querySelector('main').hidden = true;
});
window.addEventListener('pageshow', event => {
  if (event.persisted) window.location.reload();
});

const detail = document.querySelector('.public-task-details');
if (detail && typeof detail.showModal === 'function') {
  detail.removeAttribute('open');
  detail.showModal();
  detail.addEventListener('cancel', event => {
    event.preventDefault();
    location.assign(detail.querySelector('[data-public-detail-close]').href);
  });
}

document.querySelector('main').addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (!(event.target instanceof Element) || event.target.closest('a, button, details, [popover]')) return;
  const card = event.target.closest('[data-public-click-open]');
  if (!card || window.getSelection()?.isCollapsed === false) return;
  card.querySelector('[data-public-work-link]')?.click();
});

const workSearch = document.querySelector('[data-public-work-search]');
if (workSearch) {
  const input = workSearch.querySelector('input');
  const results = Array.from(document.querySelectorAll('[data-public-search-result]'), element=>({
    element,
    titles:Array.from(element.querySelectorAll('[data-work-title]'), title=>title.textContent.toLocaleLowerCase('th')),
  }));
  const groups = document.querySelectorAll('[data-public-search-group]');
  const count = document.querySelector('[data-public-work-count]');
  const empty = document.querySelector('[data-public-work-empty]');
  function filterWork() {
    const query = input.value.trim().toLocaleLowerCase('th');
    let shown = 0;
    for (const {element,titles} of results) {
      element.hidden = !titles.some(title=>title.includes(query));
      if (!element.hidden) shown++;
    }
    for (const group of groups) group.hidden = !group.querySelector('[data-public-search-result]:not([hidden])');
    count.textContent = `${shown} งาน`;
    empty.hidden = shown > 0;
  }
  workSearch.hidden = false;
  input.addEventListener('input',filterWork);
  filterWork();
}

const donation = document.querySelector('details#donate');
if (donation) {
  const showDonation = () => { if (location.hash === '#donate') donation.open = true; };
  showDonation();
  window.addEventListener('hashchange', showDonation);
  const copy = donation.querySelector('[data-copy-donate]');
  if (navigator.clipboard && copy) {
    copy.hidden = false;
    copy.addEventListener('click',async () => {
      const status = donation.querySelector('[data-copy-status]');
      try {
        await navigator.clipboard.writeText(donation.querySelector('[data-donate-number]').textContent);
        status.textContent = 'คัดลอกแล้ว';
      } catch {
        status.textContent = 'เลือกและคัดลอกเลขจากข้อความได้';
      }
    });
  }
}
