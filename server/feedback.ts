import { createHash, randomUUID } from 'node:crypto';
import { MongoServerError } from 'mongodb';
import { feedbackCategories, feedbackContextFields, feedbackContextLimit, feedbackPages, sanitizeFeedbackContextText, type FeedbackContext } from '../shared/feedback.ts';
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
  const document = {_id:id,...feedback,createdAt:new Date().toISOString()};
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
