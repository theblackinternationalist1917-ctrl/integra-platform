import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessmentOf, hiddenReadouts } from '../src/renderer/js/courseAssessment.js';

test('reasoning hides calculated readouts; reading preserves the graphic while hiding its direct answer readout', () => {
  const figure={derived:[{name:'total',formula:'a+b'},{name:'difference',formula:'a-b'}],x:{min:0,max:10},y:{min:0,max:20}};
  for(const type of ['numeric','choice'])assert.deepEqual(hiddenReadouts({type,figure}),['total','difference']);
  assert.deepEqual(hiddenReadouts({type:'read',ask:'total',figure}),['total']);
  assert.deepEqual(hiddenReadouts({type:'set',figure}),[],'interactive adjustment keeps feedback');
  assert.deepEqual(figure.x,{min:0,max:10});assert.deepEqual(figure.y,{min:0,max:20});
  const context=assessmentOf({type:'read',prompt:'Read the height from the graph.',ask:'total',figure,at:{a:2},answer:4,explanation:'PRIVATE SOLUTION'});
  assert.equal(context.ask,'total');assert.deepEqual(context.at,{a:2});
  assert.ok(!JSON.stringify(context).includes('answer')&&!JSON.stringify(context).includes('PRIVATE SOLUTION'));
});
