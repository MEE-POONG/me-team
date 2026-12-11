import type { ProjectCreationQuota } from './billing-plans.ts';
import type { ProjectDetails } from './project-details.ts';

export const projectImportLimit = 20;
export const projectImportPreviewPath = '/api/projects/import/preview';
export const projectImportCommitPath = '/api/projects/import';

export type ProjectImportRow = ProjectDetails & {
  id: string;
  selected: boolean;
  targetProjectId: string | null;
};

export type ProjectImportInput = { workspaceId: string; rows: ProjectImportRow[] };
export type ProjectImportCommand = ProjectImportInput & { requestId: string; review: string };

export type ImportMatch = { id: string; name: string; canManage: boolean };
export type ImportDecision = 'create' | 'link' | 'existing' | 'review' | 'skipped';
export type ProjectImportPreview = {
  review: string;
  quota: ProjectCreationQuota;
  available: number | null;
  createCount: number;
  ready: boolean;
  rows: { id: string; decision: ImportDecision; message: string; matches: ImportMatch[] }[];
};

export type ProjectImportResult = {
  workspaceName: string;
  rows: { id: string; projectId: string; name: string; status: 'created' | 'linked' | 'existing' }[];
};

export type ProjectImportOutcome = { state: 'saved'; result: ProjectImportResult } |
  { state: 'review'; preview: ProjectImportPreview };
