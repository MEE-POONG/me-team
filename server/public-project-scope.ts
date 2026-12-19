// Explicitly reviewed publications keep their approved scope. Earlier direct
// publications only have a directory flag and a single creation/decision time.
export const livePublicWorkspaceExpression = {$or:[
  {$eq:['$publication.liveWorkspace',true]},
  {$and:[
    {$eq:['$publication.directoryListed',true]},
    {$eq:[{$type:'$publication.draft.taskIds'},'missing']},
    {$eq:[{$type:'$publication.submittedAt'},'string']},
    {$eq:['$publication.submittedAt','$publication.decisionAt']},
  ]},
]};

export function isLivePublicWorkspace(publication:{liveWorkspace?:true;directoryListed?:true;
  draft?:{taskIds?:string[]};submittedAt?:string;decisionAt?:string}) {
  return publication.liveWorkspace === true || (publication.directoryListed === true
    && publication.draft?.taskIds === undefined && typeof publication.submittedAt === 'string'
    && publication.submittedAt === publication.decisionAt);
}
