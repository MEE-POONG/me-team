// Recheck publication if the browser restores this page from its back/forward cache.
window.addEventListener('pagehide', event => {
  if (event.persisted) document.querySelector('main').hidden = true;
});
window.addEventListener('pageshow', event => {
  if (event.persisted) window.location.reload();
});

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
