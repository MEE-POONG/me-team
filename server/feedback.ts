import { createHash, randomUUID } from 'node:crypto';
import { MongoServerError } from 'mongodb';
import { feedbackCategories, feedbackContextFields, feedbackContextLimit, feedbackPages, feedbackReplyLimit,
  feedbackStatusLabels, feedbackThreadIdPattern, sanitizeFeedbackContextText, type FeedbackContext, type FeedbackList, type FeedbackReply,
  type FeedbackSummary, type FeedbackThread } from '../shared/feedback.ts';
import { notificationRetentionSeconds, type FeedbackNotification } from '../shared/notifications.ts';
import type { WorkspacePage } from '../shared/routes.ts';
import { rows, type Store } from './mongo.ts';
import { ApiError, choice, stringField } from './task-validation.ts';
import { readRequestId } from './creation-request.ts';

const invalidSubmission = 'รหัสการส่งข้อเสนอแนะไม่ถูกต้อง';

function feedbackContext(value:unknown):FeedbackContext | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const input = value as Record<string,unknown>;
  const context:FeedbackContext = {};
  if (typeof input.page === 'string' && Object.hasOwn(feedbackPages,input.page)) context.page = input.page as WorkspacePage;
  for (const key of Object.keys(feedbackContextFields) as (keyof typeof feedbackContextFields)[]) {
    if (input[key] === undefined) continue;
    const text = sanitizeFeedbackContextText(stringField(input[key],feedbackContextFields[key],feedbackContextLimit));
    if (text) context[key] = text;
  }
  return Object.keys(context).length ? context : undefined;
}

export async function submitFeedback(store:Store, accountId:string, body:Record<string,unknown>, limitNew:()=>void) {
  const subject = stringField(body.subject,'หัวข้อ',120,true);
  const message = stringField(body.message,'รายละเอียด',4000,true);
  const category = body.category === undefined ? undefined : choice(body.category,Object.keys(feedbackCategories));
  const context = category === 'bug' && body.contextConsent === true ? feedbackContext(body.context) : undefined;
  const feedback = {accountId,subject,message,...(category ? {category} : {}),...(context ? {context} : {})};
  const collection = rows(store,'feedback');
  const id = randomUUID();
  const document = {_id:id,...feedback,createdAt:new Date().toISOString(),lastOwnerMessageId:id,supportUnread:true};
  const submissionId = readRequestId(body.submissionId,invalidSubmission);
  if (!submissionId) {
    limitNew();
    await collection.insertOne(document);
    return {id,created:true};
  }
  const filter = {accountId,submissionId};
  const submissionHash = createHash('sha256').update(JSON.stringify(feedback)).digest('hex');
  const projection = {_id:1,submissionHash:1};
  let saved = await collection.findOne(filter,{projection});
  if (!saved) {
    limitNew();
    try {
      saved = await collection.findOneAndUpdate(filter,{$setOnInsert:{...document,submissionId,submissionHash}},
        {upsert:true,returnDocument:'after',projection});
    } catch (error) {
      if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
      saved = await collection.findOne(filter,{projection});
      if (!saved) throw error;
    }
  }
  if (!saved) throw new Error('Feedback upsert returned no record');
  if (saved.submissionHash !== submissionHash) throw new ApiError(409,'รหัสการส่งนี้ถูกใช้กับข้อเสนอแนะอื่นแล้ว');
  return {id:saved._id as string,created:saved._id === id};
}

export async function readFeedbackReceipt(store:Store, accountId:string, value:string) {
  const submissionId = readRequestId(value,invalidSubmission);
  if (!submissionId) throw new ApiError(400,invalidSubmission);
  const saved = await rows(store,'feedback').findOne({accountId,submissionId},{projection:{_id:1}});
  return {id:typeof saved?._id === 'string' ? saved._id : null};
}

const summaryFields = {subject:1,category:1,status:1,createdAt:1,lastActivityAt:1,lastSupportReplyId:1,ownerReadReplyId:1};
const pageSize = 20;

function summary(record):FeedbackSummary {
  return {
    id:record._id,subject:record.subject,category:record.category,createdAt:record.createdAt,
    status:Object.hasOwn(feedbackStatusLabels,record.status) ? record.status : 'new',
    lastActivityAt:record.lastActivityAt ?? record.createdAt,
    unread:Boolean(record.lastSupportReplyId && record.lastSupportReplyId !== record.ownerReadReplyId),
  };
}

export async function listOwnFeedback(store:Store, accountId:string, after:string | null):Promise<FeedbackList> {
  const filter = {accountId};
  const collection = rows(store,'feedback');
  if (after) {
    if (!feedbackThreadIdPattern.test(after)) throw new ApiError(400,'รายการถัดไปไม่ถูกต้อง');
    const cursor = await collection.findOne({accountId,_id:after},{projection:{createdAt:1}});
    if (!cursor) throw new ApiError(404,'ไม่พบข้อเสนอแนะ');
    Object.assign(filter,{$or:[
      {createdAt:{$lt:cursor.createdAt}}, {createdAt:cursor.createdAt,_id:{$lt:cursor._id}},
    ]});
  }
  const records = await collection.find(filter,{projection:summaryFields})
    .sort({createdAt:-1,_id:-1}).limit(pageSize+1).toArray();
  const items = records.slice(0,pageSize).map(summary);
  return {items,...(records.length > pageSize ? {next:items.at(-1)?.id} : {})};
}

export async function readOwnFeedback(store:Store, accountId:string, id:string):Promise<FeedbackThread> {
  const record = await rows(store,'feedback').findOne({accountId,_id:id},{
    projection:{...summaryFields,message:1,context:1,replies:1},
  });
  if (!record) throw new ApiError(404,'ไม่พบข้อเสนอแนะ');
  return {...summary(record),message:record.message,context:record.context,replies:(record.replies ?? [])
    .map(({id,author,message,createdAt,status}:FeedbackReply)=>({id,author,message,createdAt,status})),
    lastSupportReplyId:record.lastSupportReplyId};
}

export async function replyToOwnFeedback(store:Store, accountId:string, id:string, body:Record<string,unknown>) {
  const message = stringField(body.message,'ข้อความ',feedbackReplyLimit,true);
  const requestId = readRequestId(body.requestId,'รหัสการส่งข้อความไม่ถูกต้อง');
  if (!requestId) throw new ApiError(400,'รหัสการส่งข้อความไม่ถูกต้อง');
  const collection = store.db.collection<{
    _id:string; accountId:string; replies?:FeedbackReply[]; lastActivityAt?:string; lastOwnerMessageId?:string; supportUnread?:boolean;
  }>('feedback');
  const createdAt = new Date().toISOString();
  const reply:FeedbackReply = {id:requestId,author:'owner',message,createdAt};
  const result = await collection.updateOne({accountId,_id:id,'replies.id':{$ne:requestId}},{
    $push:{replies:reply},$set:{lastActivityAt:createdAt,lastOwnerMessageId:requestId,supportUnread:true},
  });
  if (!result.matchedCount) {
    const saved = await collection.findOne({accountId,_id:id},{projection:{replies:{$elemMatch:{id:requestId}}}});
    if (!saved) throw new ApiError(404,'ไม่พบข้อเสนอแนะ');
    if (saved.replies?.[0]?.author !== 'owner' || saved.replies[0].message !== message)
      throw new ApiError(409,'รหัสการส่งนี้ถูกใช้กับข้อความอื่นแล้ว');
  }
  return readOwnFeedback(store,accountId,id);
}

export async function visibleFeedbackNotifications(store:Store, accountId:string):Promise<FeedbackNotification[]> {
  const since = new Date(Date.now() - notificationRetentionSeconds * 1000).toISOString();
  const records = await rows(store,'feedback').find({accountId,lastSupportReplyAt:{$gt:since}},{
    projection:{...summaryFields,lastSupportReplyAt:1},session:store.session,
  }).toArray();
  return records.map(record=>({
    id:`feedback:${record._id}`,kind:'feedback-replied',threadId:record._id,title:record.subject,
    createdAt:record.lastSupportReplyAt,replyId:record.lastSupportReplyId,alreadyRead:!summary(record).unread,
  }));
}

export async function setOwnFeedbackRead(store:Store, accountId:string, id:string, through:unknown, read = true) {
  if (typeof through !== 'string' || !/^[a-f0-9]{32}$/.test(through)) throw new ApiError(400,'รหัสข้อความไม่ถูกต้อง');
  const collection = rows(store,'feedback');
  const result = await collection.updateOne({accountId,_id:id,lastSupportReplyId:through},
    read ? {$set:{ownerReadReplyId:through}} : {$unset:{ownerReadReplyId:''}},
    {session:store.session});
  if (!result.matchedCount && !await collection.findOne({accountId,_id:id},{projection:{_id:1},session:store.session}))
    throw new ApiError(404,'ไม่พบข้อเสนอแนะ');
}
