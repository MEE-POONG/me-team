export const projectDescriptionLimit = 1500;
export const projectRepositoryLimit = 20;
export const projectRepositoryInputLimit = 3600;
export const projectDetailsConflictCode = 'project_details_conflict';
export const projectDeleteReviewChangedCode = 'project_delete_review_changed';

export type ProjectDeleteAccess = {
  pendingInvitations: number;
  activeGrants: number;
  helpers: number;
  advisors: number;
  pendingViewInvitations: number;
  activeViewGrants: number;
  publicRead: boolean;
};

export type ProjectDeleteReview = { name: string; active: number; trash: number; access: ProjectDeleteAccess; review: string };

export type ProjectDetails = {
  name: string;
  description: string;
  repositoryUrls: string[];
};

export const projectDetailFields = ['name', 'description', 'repositoryUrls'] as const;

export function githubRepositoryUrl(value: unknown) {
  if (typeof value !== 'string') return null;
  const match = /^https:\/\/(?:www\.)?github\.com\/([\da-z](?:[\da-z_-]{0,37}[\da-z])?)\/([\da-z_.-]{1,104})\/?$/i.exec(value.trim());
  if (!match) return null;
  const [, owner, path] = match;
  const repository = path.replace(/\.git$/i, '');
  if (!repository || repository.length > 100 || repository === '.' || repository === '..' || /\.git$/i.test(repository)) return null;
  return `https://github.com/${owner}/${repository}`;
}

export function normalizeProjectRepositoryUrls(values: unknown[]): { urls: string[] } | { invalidAt: number } {
  const unique = new Map<string, string>();
  for (const [index, value] of values.entries()) {
    const url = githubRepositoryUrl(value);
    if (!url) return {invalidAt: index};
    const key = url.toLowerCase();
    if (!unique.has(key)) unique.set(key, url);
  }
  return {urls: [...unique.values()]};
}

export function sameProjectDetail(first: unknown, second: unknown) {
  if (Array.isArray(first) && Array.isArray(second)) {
    return first.length === second.length && first.every((value, index) => value === second[index]);
  }
  return first === second;
}
