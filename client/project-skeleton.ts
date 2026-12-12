import type { WorkspaceRoute } from '../shared/routes';

export type ProjectSkeletonKind = 'project' | 'shared-project';

export function projectSkeletonKind(route: WorkspaceRoute, opensTaskBoard = false): ProjectSkeletonKind | undefined {
  if (opensTaskBoard || !route?.projectId) return undefined;
  if (route.page === 'project') return 'project';
  if (route.page === 'shared') return 'shared-project';
}

const projectActions = [93, 109, 91, 115, 84, 114, 101]
  .map(width => `<span class="secondary skeleton project-skeleton-control" style="--placeholder-width:${width}px"></span>`).join('');

// Static markup shared by the server-rendered shell and workspace navigation.
export function projectSkeleton(kind: ProjectSkeletonKind) {
  const shared = kind === 'shared-project';
  return `${shared ? '<span class="secondary task-board-back skeleton project-skeleton-back"></span>' : ''}
    <header class="project-heading project-skeleton-header ${shared ? 'shared-project-skeleton-header' : 'team-project-heading'}">
      <div class="project-identity">
        <span class="project-symbol"><span class="skeleton project-skeleton-symbol"></span></span>
        <div class="project-skeleton-identity">
          <h1 class="project-skeleton-title"><span class="skeleton"></span>${shared ? '<span class="skeleton"></span>' : ''}</h1>
          ${shared ? '' : `<div class="project-completion project-skeleton-progress"><span class="skeleton"></span><span class="skeleton"></span></div>
          <p class="project-assignees project-skeleton-assignees"><span class="skeleton"></span></p>`}
        </div>
      </div>
      <div class="heading-actions">${shared ? '' : `${projectActions}<span class="primary skeleton project-skeleton-control" style="--placeholder-width:91px"></span>`}</div>
    </header>
    ${shared ? `<div class="utility-list">${Array.from({length:3}, () => `<div class="utility-row project-skeleton-shared-row">
      <span class="utility-icon"><span class="skeleton project-skeleton-symbol"></span></span><span class="row-text skeleton-stack"><span class="skeleton skeleton-short"></span><span class="skeleton skeleton-medium"></span><span class="skeleton skeleton-short"></span></span>
    </div>`).join('')}</div>` : `<section class="tasks-section project-tasks task-list-page">
      <div class="task-folder-bar"><span class="secondary skeleton project-skeleton-control" style="--placeholder-width:106px"></span><span class="secondary skeleton project-skeleton-control" style="--placeholder-width:111px"></span></div>
      <div class="task-list-toolbar">
        <span class="task-list-search skeleton"></span><span class="list-mode task-list-scope skeleton"></span><span class="list-mode project-skeleton-view-mode skeleton"></span><span class="filter-btn skeleton"></span>
      </div>
      <div class="mt-task-grid">${Array.from({length:3}, () => `<div class="project-skeleton-card skeleton-stack"><span class="skeleton skeleton-short"></span><span class="skeleton skeleton-medium"></span><span class="skeleton"></span></div>`).join('')}</div>
    </section>`}`;
}
