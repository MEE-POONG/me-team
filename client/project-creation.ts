import { creationRequest } from './creation-request';
import { readProjectDetails } from './project-details';

const endpoint = '/api/projects';
const attempts = new WeakMap<HTMLFormElement,ReturnType<typeof creationRequest>>();

export function projectCreationFields(form:HTMLFormElement, data:FormData) {
  return {
    ...readProjectDetails(data),
    color:data.get('color'),
    workflow:data.get('workflow'),
    workspaceId:String(data.get('workspaceId') ?? form.dataset.workspaceId ?? ''),
    requiresTest:data.get('requiresTest') === 'true',
    assigneeIds:data.getAll('assigneeId').map(String),
  };
}

export function retryingProjectCreation(form:HTMLFormElement, data?:FormData) {
  const attempt = attempts.get(form);
  return Boolean(attempt?.matches(endpoint,projectCreationFields(form,data ?? new FormData(form))));
}

export function submitProjectCreation(form:HTMLFormElement, fields:ReturnType<typeof projectCreationFields>) {
  const attempt = attempts.get(form) ?? creationRequest('โปรเจกต์');
  attempts.set(form,attempt);
  return attempt.send(endpoint,fields);
}
