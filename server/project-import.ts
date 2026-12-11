import { createHash } from 'node:crypto';
import { rows, type Store } from './mongo.ts';
import { createProject, editProject, projectCreationWorkspace } from './tasks.ts';
import { ApiError, idField } from './task-validation.ts';
import { projectDetails } from './project-details.ts';
import { projectManagementAccess } from './project-permissions.ts';
import { readProjectCreationQuota } from './project-quota.ts';
import { normalizeProjectRepositoryUrls, projectRepositoryLimit } from '../shared/project-details.ts';
import { projectImportLimit, type ImportDecision, type ImportMatch, type ProjectImportInput, type ProjectImportOutcome, type ProjectImportPreview, type ProjectImportResult } from '../shared/project-import.ts';

type Workspace = Awaited<ReturnType<typeof projectCreationWorkspace>>;
type Project = { _id: string; name: string; repositoryUrls?: string[]; creatorId?: string; memberIds?: string[]; managerIds?: string[] };
type ImportReceipt = { _id: string; workspaceId: string; commandHash: string; result: ProjectImportResult };
type Entry = ProjectImportPreview['rows'][number] & { target?: Project; urls?: string[] };

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const nameKey = (name: string) => name.trim().normalize('NFKC').toLowerCase();

function readInput(raw: Record<string, unknown>): ProjectImportInput {
  const workspaceId = idField(raw.workspaceId);
  if (!Array.isArray(raw.rows) || !raw.rows.length || raw.rows.length > projectImportLimit) {
    throw new ApiError(400, `เลือกนำเข้าได้ 1–${projectImportLimit} กลุ่มต่อครั้ง`);
  }
  const ids = new Set<string>();
  const items = raw.rows.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.selected !== 'boolean') throw new ApiError(400, 'รูปแบบกลุ่มนำเข้าไม่ถูกต้อง');
    const id = idField(item.id);
    if (ids.has(id)) throw new ApiError(400, 'รหัสกลุ่มนำเข้าซ้ำกัน');
    ids.add(id);
    const {name,description,repositoryUrls} = projectDetails({name:item.name ?? '',description:item.description ?? '',repositoryUrls:item.repositoryUrls ?? []});
    if (!repositoryUrls.length) throw new ApiError(400, `กรุณาใส่ลิงก์ GitHub ให้ ${name}`);
    return {id,name,description,repositoryUrls,selected:item.selected,targetProjectId:item.targetProjectId == null ? null : idField(item.targetProjectId)};
  });
  return {workspaceId,rows:items};
}

async function buildPreview(store: Store, actorId: string, workspace: Workspace, input: ProjectImportInput) {
  const options = {session:store.session};
  const quota = await readProjectCreationQuota(store,actorId,workspace);
  const available = quota.projectLimit === null ? null : Math.max(0,quota.projectLimit-quota.createdProjects);
  const data = await rows(store,'projects').find<Project>({workspaceId:workspace._id},
    {...options,projection:{name:1,repositoryUrls:1,creatorId:1,memberIds:1,managerIds:1}}).sort({_id:1}).toArray();
  const byId = new Map(data.map(project => [project._id,project]));
  const byName = new Map<string, Project[]>();
  const byRepo = new Map<string, Project[]>();
  const storedUrls = new Map<string, string[]>();
  const add = (map:Map<string,Project[]>,key:string,project:Project) => {
    const list = map.get(key) ?? [];
    list.push(project);
    map.set(key,list);
  };
  for (const project of data) {
    add(byName,nameKey(project.name),project);
    const normalized = normalizeProjectRepositoryUrls(Array.isArray(project.repositoryUrls) ? project.repositoryUrls : []);
    const urls = 'urls' in normalized ? normalized.urls : [];
    storedUrls.set(project._id,urls);
    for (const url of urls) add(byRepo,url.toLowerCase(),project);
  }
  const counts = new Map<string,number>();
  const names = new Map<string,number>();
  for (const item of input.rows.filter(item=>item.selected)) {
    for (const url of item.repositoryUrls) counts.set(url.toLowerCase(),(counts.get(url.toLowerCase()) ?? 0)+1);
    if (!item.targetProjectId) names.set(nameKey(item.name),(names.get(nameKey(item.name)) ?? 0)+1);
  }
  const plannedUrls = new Map(storedUrls);
  const canManage = (project:Project) => projectManagementAccess(project,actorId,workspace.role).canManage;
  const entries = input.rows.map((item):Entry => {
    const keys = item.repositoryUrls.map(url=>url.toLowerCase());
    const repositoryMatches = [...new Set(keys.flatMap(key=>byRepo.get(key) ?? []))];
    const matched = [...new Set([...(byName.get(nameKey(item.name)) ?? []),...repositoryMatches])];
    const target = item.targetProjectId ? byId.get(item.targetProjectId) : undefined;
    if (target && !matched.includes(target)) matched.push(target);
    const matches:ImportMatch[] = matched.map(project=>({id:project._id,name:project.name,canManage:canManage(project)}));
    const result = (decision:ImportDecision,message:string,project?:Project,urls?:string[]):Entry =>
      ({id:item.id,decision,message,matches,target:project,urls});
    if (!item.selected) return result('skipped','เก็บไว้ในร่าง');
    if (keys.some(key => counts.get(key) > 1)) return result('review','มีลิงก์ซ้ำในกลุ่มที่เลือก กรุณารวมกลุ่มหรือยกเลิกการเลือกกลุ่มที่ซ้ำ');
    if (item.targetProjectId) {
      if (!target || !canManage(target)) return result('review','ไม่มีสิทธิ์เพิ่มลิงก์ในโปรเจกต์ที่เลือกแล้ว');
      const existing = plannedUrls.get(target._id) ?? [];
      const storedKeys = new Set(existing.map(url=>url.toLowerCase()));
      const additions = item.repositoryUrls.filter(url=>!storedKeys.has(url.toLowerCase()));
      if (!additions.length) return result('existing',`ลิงก์อยู่ใน ${target.name} แล้ว`,target);
      if (additions.some(url=>byRepo.has(url.toLowerCase()))) return result('review','ลิงก์ที่จะเพิ่มอยู่ในโปรเจกต์อื่นแล้ว กรุณาตรวจรายการที่ตรงกัน');
      const urls = [...existing,...additions];
      if (urls.length > projectRepositoryLimit) return result('review',`โปรเจกต์เดิมใส่ลิงก์ได้สูงสุด ${projectRepositoryLimit} รายการ`);
      plannedUrls.set(target._id,urls);
      return result('link',`เพิ่ม ${additions.length} ลิงก์ใน ${target.name}`,target,urls);
    }
    if (repositoryMatches.length === 1 && keys.every(key=>(byRepo.get(key) ?? []).includes(repositoryMatches[0]))) {
      return result('existing',`ลิงก์อยู่ใน ${repositoryMatches[0].name} แล้ว`,repositoryMatches[0]);
    }
    if (matched.length) return result('review','พบชื่อหรือลิงก์ตรงกับโปรเจกต์เดิม กรุณาเลือกโปรเจกต์เดิมหรือปรับกลุ่ม');
    if (names.get(nameKey(item.name)) > 1) return result('review','ชื่อซ้ำในชุดนี้ กรุณาแก้ชื่อหรือรวมกลุ่ม');
    return result('create','สร้างโปรเจกต์ใหม่');
  });
  const createCount = entries.filter(entry=>entry.decision === 'create').length;
  const ready = entries.some(entry=>entry.decision !== 'skipped') && !entries.some(entry=>entry.decision === 'review') &&
    (available === null || createCount <= available);
  const preview: ProjectImportPreview = {
    review:hash({input,quota,entries:entries.map(({target,...entry})=>({...entry,targetId:target?._id}))}),
    quota,available,createCount,ready,rows:entries.map(({id,decision,message,matches})=>({id,decision,message,matches})),
  };
  return {preview,entries};
}

export async function previewProjectImport(store: Store, actorId: string, raw: Record<string, unknown>) {
  const input = readInput(raw);
  const workspace = await projectCreationWorkspace(store,actorId,input.workspaceId);
  return (await buildPreview(store,actorId,workspace,input)).preview;
}

export async function commitProjectImport(store: Store, actorId: string, raw: Record<string, unknown>):Promise<ProjectImportOutcome> {
  const input = readInput(raw);
  if (typeof raw.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(raw.requestId) || typeof raw.review !== 'string' || !/^[a-f0-9]{64}$/.test(raw.review)) {
    throw new ApiError(400,'กรุณาตรวจพรีวิวชุดนำเข้าก่อนบันทึก');
  }
  // All project mutations in this workspace serialize on the same document.
  const workspace = await projectCreationWorkspace(store,actorId,input.workspaceId,true);
  const receipts = store.db.collection<ImportReceipt>('project_import_receipts');
  const _id = JSON.stringify([actorId,workspace._id,raw.requestId]);
  const options = {session:store.session};
  const commandHash = hash({input,review:raw.review});
  const receipt = await receipts.findOne({_id},options);
  if (receipt) {
    if (receipt.commandHash !== commandHash) throw new ApiError(409,'รหัสชุดนำเข้านี้ถูกใช้กับข้อมูลอื่นแล้ว');
    return {state:'saved',result:receipt.result};
  }
  const {preview,entries} = await buildPreview(store,actorId,workspace,input);
  if (!preview.ready || preview.review !== raw.review) return {state:'review',preview};
  const result:ProjectImportResult = {workspaceName:workspace.name,rows:[]};
  for (const [index,entry] of entries.entries()) {
    if (entry.decision === 'skipped' || entry.decision === 'review') continue;
    const item = input.rows[index];
    if (entry.decision === 'create') {
      const projectId = await createProject(store,actorId,{workspaceId:workspace._id,name:item.name,description:item.description,repositoryUrls:item.repositoryUrls});
      result.rows.push({id:item.id,projectId,name:item.name,status:'created'});
      continue;
    }
    if (entry.decision === 'link') await editProject(store,actorId,entry.target._id,{repositoryUrls:entry.urls});
    result.rows.push({id:item.id,projectId:entry.target._id,name:entry.target.name,status:entry.decision==='link' ? 'linked' : 'existing'});
  }
  await receipts.insertOne({_id,workspaceId:workspace._id,commandHash,result},options);
  return {state:'saved',result};
}
