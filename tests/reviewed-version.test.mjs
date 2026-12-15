import test from 'node:test';
import assert from 'node:assert/strict';
import {evidenceAlerts} from '../app/verification-utils.ts';
test('only exact reviewed version clears changes; failed and stale sources still warn',()=>{
  const now=Date.now(), v={u:{hash:'new',documentHash:null}};
  const check=patch=>evidenceAlerts(['u'],{u:{ok:true,changed:true,hash:'new',checkedAt:new Date(now).toISOString(),...patch}},now,v);
  assert.deepEqual(check({}),[]);
  for(const patch of [{ok:false},{hash:'old',changed:false},{documentHash:'different'},{checkedAt:'2020-01-01'}])assert.equal(check(patch).length,1);
});
