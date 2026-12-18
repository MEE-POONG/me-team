import { esc, icon } from './ui';

const sectionLabels = {
  general: {label:'ทั่วไป',glyph:'settings-2'},
  people: {label:'จัดการคน',glyph:'users'},
  access: {label:'การเข้าถึงและแชร์',glyph:'lock-keyhole'},
};

export type ProjectSettingsSection = keyof typeof sectionLabels;
export type ProjectSettingsNavigation = {
  projectName:string;
  sections:readonly ProjectSettingsSection[];
  active:ProjectSettingsSection;
  select:(section:ProjectSettingsSection, dialog:HTMLDialogElement)=>void;
  restoreFocus:()=>void;
  cover?:File;
};

export function mountProjectSettingsNavigation(dialog:HTMLDialogElement, settings:ProjectSettingsNavigation) {
  dialog.classList.add('project-settings-dialog');
  dialog.removeAttribute('aria-labelledby');
  dialog.setAttribute('aria-label',`ตั้งค่าโปรเจกต์ · ${settings.projectName}`);
  const header = dialog.querySelector<HTMLElement>('.dialog-head');
  const title = document.createElement('div');
  title.className = 'project-settings-title';
  title.innerHTML = `<p>ตั้งค่าโปรเจกต์</p><h2>${esc(settings.projectName)}</h2>`;
  header.querySelector('h2')?.remove();
  header.prepend(title);

  const nav = document.createElement('nav');
  nav.className = 'project-settings-nav';
  nav.setAttribute('aria-label','หมวดตั้งค่าโปรเจกต์');
  nav.innerHTML = settings.sections.map(section=>{
    const {label,glyph} = sectionLabels[section];
    return `<button type="button" data-project-settings-section="${section}"${section === settings.active ? ' aria-current="page" autofocus' : ''}>
      ${icon(glyph,16)}<span>${label}</span></button>`;
  }).join('');
  nav.addEventListener('click',event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-project-settings-section]');
    const section = button?.dataset.projectSettingsSection as ProjectSettingsSection | undefined;
    if (!section || section === settings.active || dialog.dataset.saving || dialog.querySelector('[data-saving]')) return;
    settings.select(section,dialog);
  });
  header.after(nav);
}
