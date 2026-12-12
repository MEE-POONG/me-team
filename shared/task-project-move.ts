export const taskProjectMoveSourceChangedCode = 'task_project_move_source_changed';
export const taskProjectMoveScopeChangedCode = 'task_project_move_scope_changed';

export type TaskProjectMoveExpectation = {
  workspaceId: string;
  projectId: string | null;
};

export type TaskProjectMoveReview = TaskProjectMoveExpectation & {
  accountId: string;
  title: string;
  projectName: string | null;
  destinations: {id: string; name: string}[];
};
