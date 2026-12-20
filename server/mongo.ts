import { MongoClient, type ClientSession, type Db, type Collection, type IndexDescription } from 'mongodb';
import { notificationRetentionSeconds } from '../shared/notifications.ts';
import { backfillTaskKeys, initializeTaskKeys } from './task-keys.ts';

export type Store = {db:Db, session?:ClientSession};
export const rows = (store:Store,name:string):Collection<any> => store.db.collection<any>(name);

let previousSeq = 0;
export function nextSeq() {
  previousSeq = Math.max(previousSeq + 1,Date.now()*1000);
  return previousSeq;
}

const feedbackReplyIndexName = 'accountId_1_lastSupportReplyAt_-1';

const indexes:Record<string,IndexDescription[]> = {
  users:[{key:{email:1},unique:true,partialFilterExpression:{email:{$type:'string'}},collation:{locale:'en',strength:2}},
    {key:{username:1},unique:true,partialFilterExpression:{username:{$type:'string'}}},
    {key:{googleSubject:1},unique:true,sparse:true},
    {key:{'passwordReset.hash':1},unique:true,sparse:true}],
  email_verifications:[{key:{expiresAt:1},expireAfterSeconds:0}],
  email_verification_deliveries:[{key:{expiresAt:1},expireAfterSeconds:0}],
  google_account_setups:[{key:{expiresAt:1},expireAfterSeconds:0}],
  password_reset_requests:[{key:{'challenge.expiresAt':1},expireAfterSeconds:0}],
  sessions:[{key:{expiresAt:1}},{key:{userId:1}}], workspaces:[],
  members:[{key:{userId:1,workspaceId:1}},{key:{workspaceId:1,userId:1},unique:true}],
  invitations:[{key:{expiresAt:1}}], projects:[{key:{workspaceId:1}},{key:{creatorId:1}},{key:{memberIds:1}},
    {key:{'publication.key':1},unique:true,sparse:true},
    {key:{'publication.status':1,'publication.directoryListed':1,'publication.decisionAt':-1,_id:1}}],
  collaboration_invitations:[{key:{activeKey:1},unique:true,sparse:true},
    {key:{recipientId:1,status:1,workspaceId:1,scopeType:1}}, {key:{recipientEmail:1,createdAt:-1}},
    {key:{inviterId:1,createdAt:-1}}, {key:{workspaceId:1,scopeType:1,scopeId:1,status:1}}, {key:{projectId:1,status:1}},
    {key:{automaticEmail:1,status:1,createdAt:1},partialFilterExpression:{automaticEmail:true}},
    {key:{status:1,joinedEmailStarted:1},partialFilterExpression:{joinedEmail:{$type:'string'}}}],
  project_join_codes:[{key:{expiresAt:1},expireAfterSeconds:0}],
  project_join_requests:[{key:{projectId:1,workspaceId:1,status:1}},{key:{userId:1,workspaceId:1}}],
  collaboration_invitation_receipts:[{key:{workspaceId:1}}, {key:{expiresAt:1},expireAfterSeconds:0}],
  task_shares:[{key:{taskId:1,email:1},unique:true},{key:{userId:1,workspaceId:1}},
    {key:{tokenDigest:1},unique:true,sparse:true},{key:{targetUserId:1,expiresAt:1}}],
  project_shares:[{key:{projectId:1,email:1},unique:true},{key:{userId:1,workspaceId:1,projectId:1}},
    {key:{workspaceId:1}},{key:{tokenDigest:1},unique:true,sparse:true},{key:{targetUserId:1,expiresAt:1}}],
  task_invite_codes:[{key:{taskId:1}},{key:{tokenDigest:1},unique:true},{key:{expiresAt:1},expireAfterSeconds:0}],
  task_key_sequences:[],
  tasks:[{key:{workspaceId:1}},{key:{parentId:1}},{key:{deletedBatch:1}},
    {key:{workAccessRootId:1},sparse:true},
    {key:{taskKey:1},unique:true,partialFilterExpression:{taskKey:{$type:'string'}}},
    {key:{creatorId:1,creationRequestId:1},unique:true,partialFilterExpression:{creationRequestId:{$type:'string'}}},
    {key:{projectId:1,deletedBatch:1,status:1}}],
  assignments:[{key:{taskId:1,userId:1},unique:true},{key:{userId:1}}],
  board_move_receipts:[{key:{taskId:1}}], planning_poker:[],
  checklist_add_receipts:[{key:{taskId:1}},{key:{expiresAt:1},expireAfterSeconds:0}],
  task_creation_receipts:[{key:{expiresAt:1},expireAfterSeconds:0}],
  project_creation_receipts:[{key:{workspaceId:1}}],
  project_import_receipts:[{key:{workspaceId:1}}],
  project_operation_receipts:[{key:{expiresAt:1},expireAfterSeconds:0}],
  publication_receipts:[{key:{workspaceId:1}}, {key:{projectId:1}}, {key:{expiresAt:1},expireAfterSeconds:0}],
  public_project_follows:[{key:{projectId:1}},{key:{workspaceId:1}}],
  public_project_template_tasks:[{key:{templateId:1,position:1}},{key:{projectId:1}},{key:{workspaceId:1}}],
  task_folders:[{key:{userId:1,seq:-1}}],
  task_folder_links:[{key:{userId:1,taskId:1},unique:true},{key:{userId:1,folderId:1}}],
  comments:[{key:{taskId:1,seq:1}},{key:{taskId:1,createdAt:-1}},{key:{taskId:1,authorId:1,requestId:1},unique:true,
    partialFilterExpression:{requestId:{$type:'string'}}}], history:[{key:{taskId:1,seq:-1}},{key:{taskId:1,createdAt:-1}}],
  project_audit:[{key:{projectId:1,workspaceId:1,seq:-1,_id:-1}},{key:{workspaceId:1}},{key:{entityId:1}}],
  team_work_report_snapshots:[{key:{expiresAt:1},expireAfterSeconds:0}],
  history_changes:[{key:{eventId:1,field:1},unique:true}], task_transitions:[],
  reminder_settings:[],reminder_reads:[{key:{userId:1,taskId:1}}],
  task_notifications:[{key:{userId:1,createdAt:-1,_id:-1}},{key:{taskId:1}},
    {key:{createdAt:1},expireAfterSeconds:notificationRetentionSeconds}],
  project_notifications:[{key:{userId:1,createdAt:-1}},{key:{projectId:1}},{key:{workspaceId:1}},
    {key:{createdAt:1},expireAfterSeconds:notificationRetentionSeconds}],
  access_notifications:[{key:{userId:1,createdAt:-1}},{key:{createdAt:1},expireAfterSeconds:notificationRetentionSeconds}],
  comment_images:[{key:{taskId:1}}],
  attachments:[{key:{taskId:1,seq:1}}],
  attachment_chunks:[{key:{taskId:1,fileId:1,index:1},unique:true}],
  image_cleanup:[],work_image_retirements:[{key:{rootId:1}}],me_team_migrations:[],
  billing_orders:[{key:{sessionId:1},unique:true,sparse:true},{key:{meCoinReference:1},unique:true,sparse:true},
    {key:{userId:1,plan:1,workspaceId:1,status:1}},{key:{workspaceId:1,plan:1,status:1}}],
  donations:[{key:{requestId:1},unique:true},{key:{reference:1},unique:true,sparse:true},{key:{workspaceId:1,projectId:1,status:1}},{key:{receivedAt:-1,_id:-1}},
    {key:{'manualTransfer.reference':1},unique:true,sparse:true}],
  mcp_project_grants:[{key:{issuer:1,subject:1,projectId:1},unique:true}],
  mcp_project_tokens:[{key:{digest:1},unique:true},{key:{userId:1,projectId:1,workspaceId:1,resource:1,createdAt:-1,_id:1}},
    {key:{expiresAt:1},expireAfterSeconds:0}],
  feedback:[{key:{createdAt:-1,_id:-1}},{key:{accountId:1,createdAt:-1,_id:-1}},
    {key:{accountId:1,lastSupportReplyAt:-1},name:feedbackReplyIndexName,
      partialFilterExpression:{lastSupportReplyAt:{$type:'string'}}},
    {key:{supportUnread:1,createdAt:-1,_id:-1},partialFilterExpression:{supportUnread:true}},
    {key:{accountId:1,submissionId:1},unique:true,
    partialFilterExpression:{submissionId:{$type:'string'}}}]
};

export async function connectMongo(uri:string) {
  if (!uri) throw new Error('กรุณาตั้งค่า DATABASE_URL ของ MongoDB ใน .env');
  let databaseName:string;
  try {
    const address = new URL(uri);
    databaseName = decodeURIComponent(address.pathname.slice(1));
    if (!['mongodb:','mongodb+srv:'].includes(address.protocol) || !databaseName) throw new Error();
  } catch { throw new Error('DATABASE_URL ต้องเป็น MongoDB URI ที่ระบุชื่อฐานข้อมูล'); }
  const client = new MongoClient(uri,{serverSelectionTimeoutMS:8000});
  try {
    await client.connect();
    const db = client.db(databaseName);
    const hello = await db.command({hello:1});
    if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('MongoDB ต้องรองรับ transaction (replica set หรือ sharded cluster)');
    return {db,client};
  } catch (error) {
    await client.close();
    throw error;
  }
}

export async function ensureMcpGrantIndexes(store:Store) {
  await rows(store,'mcp_project_grants').createIndexes(indexes.mcp_project_grants);
}

export async function openMongo(uri:string) {
  const {db,client} = await connectMongo(uri);
  try {
    const existing = new Set((await db.listCollections({}, {nameOnly:true}).toArray()).map(c => c.name));
    await Promise.all(Object.entries(indexes).map(async ([name,definitions]) => {
      if (!existing.has(name)) {
        try { await db.createCollection(name); }
        catch (error) { if (error.code !== 48) throw error; }
      }
      if (!definitions.length) return;
      const collection = db.collection(name);
      // The older sparse index uses the same name that MongoDB generates for the partial index.
      const hasLegacyFeedbackIndex = name === 'feedback' && (await collection.indexes()).some(index=>
        index.name === feedbackReplyIndexName && index.sparse === true);
      await collection.createIndexes(hasLegacyFeedbackIndex ? definitions.map(index=>
        index.name === feedbackReplyIndexName ? {...index,name:feedbackReplyIndexName+'_partial'} : index) : definitions);
    }));
    // Older root tasks may still carry the status previously derived from their children.
    await db.collection('tasks').updateMany({
      parentId:null,manualStatus:{$type:'string'},$expr:{$ne:['$status','$manualStatus']},
    },[{$set:{status:'$manualStatus',version:{$add:['$version',1]}}}]);
    const projects = db.collection('projects');
    for await (const project of projects.find({memberIds:{$exists:false}})) {
      await atomic({db},async store=>{
        const options = {session:store.session};
        const workspaceId = project.workspaceId;
        await rows(store,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},options);
        const taskIds = await rows(store,'tasks').distinct('_id',{workspaceId,projectId:project._id},options);
        const assigned = await rows(store,'assignments').distinct('userId',{taskId:{$in:taskIds}},options);
        const members = await rows(store,'members').distinct('userId',{workspaceId,$or:[{role:'owner'},{userId:{$in:assigned}}]},options);
        await rows(store,'projects').updateOne({_id:project._id,workspaceId,memberIds:{$exists:false}},{$set:{memberIds:members}},options);
      });
    }
    await initializeTaskKeys({db});
    await backfillTaskKeys({db});
    return {db,client};
  } catch (error) {
    await client.close();
    throw error;
  }
}

export async function atomic<T>(store:Store, operation:(store:Store)=>Promise<T>):Promise<T> {
  if (store.session) return operation(store);
  return store.db.client.withSession(session => session.withTransaction(
    () => operation({db:store.db,session}),
    {readConcern:{level:'snapshot'},writeConcern:{w:'majority'},readPreference:'primary',timeoutMS:45000}
  ));
}

export function readSnapshot<T>(store:Store, operation:(store:Store)=>Promise<T>):Promise<T> {
  if (store.session) return operation(store);
  const db = store.db.client.db(store.db.databaseName,{readPreference:'primary'});
  // The driver pins these reads to one timestamp without committing a write transaction.
  return db.client.withSession({snapshot:true,defaultTimeoutMS:45000},session=>operation({db,session}));
}

