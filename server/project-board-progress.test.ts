import assert from 'node:assert/strict';
import test from 'node:test';
import { projectTaskBoardProgress } from '../shared/task-board.ts';

test('project progress counts tasks using board positions and empty boards', () => {
  const tasks = [
    {id:'completed-board',parentId:null,status:'todo'},
    {id:'completed-card',parentId:'completed-board',boardOnly:true,status:'doing',boardPlacement:{column:'done'}},
    {id:'active-board',parentId:null,status:'done',board:{columns:[{id:'qa',title:'QA'}]}},
    {id:'active-card',parentId:'active-board',boardOnly:true,status:'done',boardPlacement:{column:'qa'}},
    {id:'legacy-board',parentId:null,status:'todo'},
    {id:'legacy-card',parentId:'legacy-board',status:'done'},
    {id:'completed-empty-board',parentId:null,status:'done',emptyBoardStatus:'done',boardPlacement:{column:'done'}},
    {id:'waiting-empty-board',parentId:null,status:'done',boardPlacement:{column:'done'}},
  ] satisfies Parameters<typeof projectTaskBoardProgress>[0];

  assert.deepEqual(Object.fromEntries(projectTaskBoardProgress(tasks)), {
    'completed-board': {total:1,done:1,status:'done'},
    'active-board': {total:1,done:0,status:'doing'},
    'legacy-board': {total:1,done:1,status:'done'},
    'legacy-card': {total:0,done:0,status:'done'},
    'completed-empty-board': {total:0,done:0,status:'done'},
    'waiting-empty-board': {total:0,done:0,status:'todo'},
  });
});
