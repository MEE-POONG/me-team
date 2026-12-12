import { githubRepositoryUrl, normalizeProjectRepositoryUrls, projectDescriptionLimit, projectRepositoryInputLimit, projectRepositoryLimit, type ProjectDetails } from '../shared/project-details';
import type { Project } from './types';
import { esc, icon } from './ui';

export function projectDetailsFields(project?: Project) {
  return `<label class="field">คำอธิบายโปรเจกต์<textarea name="description" rows="3" maxlength="${projectDescriptionLimit}">${esc(project?.description ?? '')}</textarea></label>
    <label class="field">ลิงก์ GitHub<textarea name="repositoryUrls" rows="3" maxlength="${projectRepositoryInputLimit}"
      inputmode="url" spellcheck="false" autocomplete="off" aria-describedby="project-repository-help project-repository-error">${esc(project?.repositoryUrls?.join('\n') ?? '')}</textarea>
      <span class="form-help" id="project-repository-help">วางลิงก์หน้า repository จาก github.com บรรทัดละหนึ่งรายการ สูงสุด ${projectRepositoryLimit} ลิงก์</span>
    </label>
    <p class="form-error" id="project-repository-error" role="alert"></p>`;
}

function repositoryInput(value: FormDataEntryValue | null) {
  return String(value ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

export function projectRepositoryValues(text:FormDataEntryValue | null) {
  const input = repositoryInput(text);
  const validated = normalizeProjectRepositoryUrls(input);
  return 'urls' in validated ? validated.urls : input;
}

export function readProjectDetails(data: FormData): ProjectDetails {
  return {name: String(data.get('name') ?? '').trim(), description: String(data.get('description') ?? '').trim(),
    repositoryUrls: projectRepositoryValues(data.get('repositoryUrls'))};
}

export function validateProjectRepositories(form: HTMLFormElement, data: FormData) {
  const field = form.querySelector<HTMLTextAreaElement>('textarea[name="repositoryUrls"]');
  const input = repositoryInput(data.get('repositoryUrls'));
  const result = normalizeProjectRepositoryUrls(input);
  const message = input.length > projectRepositoryLimit ? `ใส่ลิงก์ GitHub ได้สูงสุด ${projectRepositoryLimit} รายการ`
    : 'invalidAt' in result ? `ลิงก์ GitHub รายการที่ ${result.invalidAt + 1} ต้องเป็น https://github.com/เจ้าของ/repository` : '';
  form.querySelector('#project-repository-error').textContent = message;
  if (message) {
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  }
  return !message;
}

export function projectDetailsOverview(project: Project) {
  const links = (project.repositoryUrls ?? []).flatMap(value => {
    const url = githubRepositoryUrl(value);
    if (!url) return [];
    const name = url.slice('https://github.com/'.length);
    return `<li><a href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="GitHub ${esc(name)} (เปิดแท็บใหม่)">${esc(name)} ${icon('external-link', 13)}</a></li>`;
  }).join('');
  if (!project.description && !links) return '';
  return `<section class="project-details-overview" aria-label="ข้อมูลโปรเจกต์">
    ${project.description ? `<p class="project-description">${esc(project.description)}</p>` : ''}
    ${links ? `<h2>GitHub</h2><ul class="project-repository-list" aria-label="ลิงก์ GitHub">${links}</ul>` : ''}
  </section>`;
}
