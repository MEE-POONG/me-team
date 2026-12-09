// Build the same-origin file URL in Mongo projections. The storage identifier stays on the server.
export function imageUrlFor(collection:'users'|'projects'|'workspaces'|'tasks') {
  return {$cond:[
    {$eq:[{$type:'$image.resourceId'},'string']},
    {$concat:['/api/'+collection+'/','$id','/image?v=',{ $ifNull:['$imageRevision','original'] }]},
    '$$REMOVE',
  ]};
}
