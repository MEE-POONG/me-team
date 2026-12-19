import { createHash } from 'node:crypto';
import { publicProjectPath, type PublicProjectPerson } from '../shared/project-publication.ts';
import { acceptedProjectGuests } from './collaboration-invitations.ts';
import type { UploadedImage } from './image-resource.ts';
import { rows, type Store } from './mongo.ts';

export type PublicProjectPeopleSource = {_id:string; workspaceId:string; memberIds?:string[]; assigneeIds?:string[]};
type Person = {_id:string; name:string; image?:UploadedImage; profileDisplay?:{showPhoto?:boolean}};

export async function readPublicProjectPeople(store:Store,projects:readonly PublicProjectPeopleSource[]) {
  const byProject = new Map<string,Person[]>();
  if (!projects.length) return byProject;
  const options = {session:store.session};
  const byId = new Map(projects.map(project=>[project._id,project]));
  const grants = await rows(store,'collaboration_invitations').find({
    $or:[...new Set(projects.map(project=>project.workspaceId))].map(acceptedProjectGuests),
    projectId:{$in:[...byId.keys()]},
  },{...options,projection:{workspaceId:1,projectId:1,scopeId:1,recipientId:1,requiresMembership:1}})
    .sort({createdAt:1,_id:1}).toArray();
  const requiringMembers = grants.filter(grant=>grant.requiresMembership);
  const memberships = requiringMembers.length ? await rows(store,'members').find({
    workspaceId:{$in:[...new Set(requiringMembers.map(grant=>grant.workspaceId))]},
    userId:{$in:[...new Set(requiringMembers.map(grant=>grant.recipientId))]},
  },{...options,projection:{workspaceId:1,userId:1}}).toArray() : [];
  const activeMembers = new Set(memberships.map(({workspaceId,userId})=>`${workspaceId}:${userId}`));
  const groups = new Map(projects.map(project=>[project._id,new Set([
    ...(project.assigneeIds ?? []).filter(id=>project.memberIds?.includes(id)),...(project.memberIds ?? []),
  ])]));
  for (const {workspaceId,projectId,scopeId,recipientId,requiresMembership} of grants) {
    if (byId.get(projectId)?.workspaceId !== workspaceId || scopeId !== projectId) continue;
    if (!requiresMembership || activeMembers.has(`${workspaceId}:${recipientId}`)) groups.get(projectId)?.add(recipientId);
  }
  const ids = [...new Set([...groups.values()].flatMap(group=>[...group]))];
  const people = await rows(store,'users').find<Person>({_id:{$in:ids},demo:{$ne:1}},
    {...options,projection:{name:1,image:1,'profileDisplay.showPhoto':1}}).toArray();
  const personById = new Map(people.filter(person=>person.name).map(person=>[person._id,person]));
  for (const [projectId,group] of groups) {
    byProject.set(projectId,[...group].map(id=>personById.get(id)).filter(Boolean));
  }
  return byProject;
}

function publicPersonKey(key:string,id:string) {
  return createHash('sha256').update(`portrait:${key}:${id}`).digest('hex').slice(0,24);
}

function visibleImage(person:Person) {
  return person.profileDisplay?.showPhoto === false ? undefined : person.image;
}

export function publicProjectPerson(person:Person,key:string):PublicProjectPerson {
  const imageUrl = visibleImage(person)?.resourceId
    ? `/api${publicProjectPath(key)}/people/${publicPersonKey(key,person._id)}/image` : undefined;
  return {name:person.name,...(imageUrl ? {imageUrl} : {})};
}

export async function readPublicProjectPortrait(store:Store,project:PublicProjectPeopleSource,key:string,personKey:string) {
  const people = (await readPublicProjectPeople(store,[project])).get(project._id);
  const person = people.find(person=>publicPersonKey(key,person._id) === personKey);
  return person && visibleImage(person);
}
