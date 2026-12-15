import test from 'node:test'
import assert from 'node:assert/strict'
import {assigned,clean,choose,limited,prompt,unchanged} from './tools/codex-hourly.mjs'

const me={id:14,kind:'agent',name:'codex'}
const now=Date.parse('2026-12-15T12:00Z')
const item={id:1,project:'testidea',projects:['testidea'],assignee:'codex',assignee_id:14,
  column:'in-progress',updated_at:'2026-12-15T11:00Z'}
const queued={...item,id:2,column:'to-do'}

test('only assigned and mapped single-project tickets',()=>{
  assert.ok(assigned(item,me))
  for(const diff of [{assignee_id:1},{assignee:'worker'},{project:'unknown'},{projects:['testidea','other']},{id:'1'}])
    assert.equal(assigned({...item,...diff},me),false)
  assert.equal(assigned(item,{...me,kind:'human'}),false)
})
test('empty queue and recent claims skip model calls, old claims resume first',()=>{
  assert.equal(choose([],[],me,now),null)
  assert.equal(choose([item],[queued],me,now-1),null)
  assert.equal(choose([item],[queued],me,now),item)
  assert.equal(choose([item,{...item,id:3}],[queued],me,now),null)
  assert.equal(choose([], [queued,{...queued,id:3}],me,now),queued)
})
test('reassignment or changes invalidate the handoff',()=>{
  assert.ok(unchanged(item,item,me))
  for(const diff of [{id:2},{assignee_id:9},{assignee:'worker'},{updated_at:'later'},{column:'done'},{project:'ttbbct'}])
    assert.equal(unchanged(item,{...item,...diff},me),false)
})
test('credit exhaustion remains retryable',()=>{
  for(const error of ['Usage limit reached','Your workspace is out of credits','usage_limit_reached','insufficient_quota','429 Too Many Requests'])
    assert.ok(limited(error))
  assert.ok(!limited('invalid json'))
})
test('remove credentials before including ticket text',()=>{
  const value='ab_'+'x'.repeat(32)
  assert.ok(!clean('Bearer '+value).includes(value))
  assert.ok(!prompt({...item,body:value,events:[{type:'comment',body:value}]}).includes(value))
})

test('reject credentials, absolute paths, traversal and protected files',async()=>{
  const {eligibleFile}=await import('./tools/codex-hourly.mjs')
  for(const name of ['../outside','/tmp/other','.env','bot/.env.local','a.pem','a.zip','.git/config','data/trades.csv','config.yaml'])
    assert.equal(eligibleFile(name),false)
  assert.ok(eligibleFile('tests/test_board91.py'))
})

test('a stale snapshot can never authorize edits',async()=>{
  const {matches}=await import('./tools/codex-hourly.mjs')
  const saved={branch:'codex/1-hourly',sha:'abc',id:1,dir:'/example',changes:[['a',420,'x']]}
  assert.ok(matches(saved,{...saved}))
  for(const change of [{id:2},{sha:'xyz'},{dir:'/other'},{branch:'main'},{changes:[]},{changes:[['a',420,'y']]}])
    assert.equal(matches(saved,{...saved,...change}),false)
})
