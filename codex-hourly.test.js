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

test('testidea goes first among queued assignments, never ahead of a running ticket',()=>{
  const other={...queued,id:7,project:'agentboard'}
  assert.equal(choose([], [other,queued],me,now),queued)
  assert.equal(choose([{...other,column:'in-progress'}],[queued],me,now).id,7)
})

test('explain partial changes without publishing content or accepting missing checkpoints',async()=>{
  const {differences}=await import('./tools/codex-hourly.mjs')
  const saved={id:1,dir:'/example',branch:'codex/1-hourly',sha:'a'.repeat(40),changes:[['a',420,'X'],['b',420,'Y']]}
  assert.deepEqual(differences(saved,structuredClone(saved)),[])
  assert.match(differences(null,saved).join(),/без контрольных/)
  assert.deepEqual(differences(null,{...saved,changes:[]}),[])
  const why=differences(saved,{...saved,sha:'b'.repeat(40),changes:[['a',493,'Z'],['c',420,'Y']]})
  for(const cause of ['HEAD','права a','SHA-256 a','Пропала правка b','Новая правка c']) assert.ok(why.join().includes(cause))
  assert.ok(!why.join().includes('Z'))
})

import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {summarizeScores} from './tools/ticket-metrics.mjs'
import {join} from 'node:path'

// Real Git and controller, fake loopback board and CLI. No network or account required.
function fixture() {
  const home=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'hourly-')))
  const env={HOME:home,PATH:process.env.PATH,USER:'fixture',AGENTBOARD_KEY:'fixture-key'}
  const repo=join(home,'code/testidea'), rules=join(home,'code/juicec231-lab-agentboard')
  const dir=join(home,'code/codex-7-hourly'), state=join(home,'.config/agentboard/hourly-7.json')
  const git=(cwd,...args)=>execFileSync('git',args,{env,cwd,stdio:'pipe',encoding:'utf8'}).trim()
  for(const path of [repo,join(rules,'BOARD'),join(home,'.config/agentboard'),join(home,'.local/bin')])
    fs.mkdirSync(path,{recursive:true})
  fs.writeFileSync(join(home,'.config/agentboard/codex.env'),'',{mode:0o600})
  fs.writeFileSync(join(rules,'BOARD/lessons.md'),'# test\n')
  fs.writeFileSync(join(rules,'BOARD/scores.json'),'{"tickets":{}}\n')
  fs.writeFileSync(join(repo,'a.txt'),'start\n')
  for(const cwd of [repo,rules]) {
    git(cwd,'init','-b',cwd===repo?'main':'codex/rules')
    git(cwd,'config','user.name','fixture')
    git(cwd,'config','user.email','fixture@example.invalid')
    git(cwd,'add','.')
    git(cwd,'commit','-m','initial')
  }
  git(repo,'worktree','add','-b','codex/7-hourly',dir)
  fs.writeFileSync(join(home,'.local/bin/codex'),`#!/bin/sh
test -z "$AGENTBOARD_KEY" || exit 3
echo started >> "$HOME/calls"
case "$(cat "$HOME/action")" in
  limit) echo partial >> a.txt; echo "usage limit reached" >&2; exit 1 ;;
  more) echo extra > new.txt; echo '{"status":"continue","summary":"more","files":[]}' ;;
  finish) grep -q '"resumeFiles":\\["a.txt","new.txt"\\]' || exit 4
    echo '{"status":"review","summary":"  checked   ","files":["a.txt","new.txt"]}' ;;
esac
`,{mode:0o700})
  fs.writeFileSync(join(home,'board.mjs'),`
import fs from 'node:fs'
const t={id:7,assignee:'codex',assignee_id:14,project:'testidea',column:'in-progress',updated_at:'2025-01-01T00:00:00Z'}
globalThis.fetch=async(url,opts)=>{
  const path=new URL(url)
  if(path.pathname==='/api/me') return Response.json({id:14,kind:'agent',name:'codex'})
  if(path.pathname==='/api/tickets') return Response.json(path.searchParams.get('column')===t.column?[t]:[])
  if(path.pathname!=='/api/tickets/7') throw Error('unexpected URL')
  if(opts.method==='PATCH') {
    const body=JSON.parse(opts.body)
    if(body.if_column!==t.column || 'assignee' in body) throw Error('unexpected patch')
    fs.appendFileSync(process.env.HOME+'/patches',body.comment)
    if(body.column)t.column=body.column
  }
  return Response.json(t)
}`)
  function tick(action) {
    fs.writeFileSync(join(home,'action'),action)
    return JSON.parse(execFileSync(process.execPath,['--import',join(home,'board.mjs'),'tools/codex-hourly.mjs','--tick'],{env,encoding:'utf8'})).status
  }
  return {home,dir,state,git,tick}
}

test('limit then continue then review commits the full verified worktree',()=>{
  const {home,dir,state,git,tick}=fixture()
  assert.equal(tick('limit'),'limit-retry-next-hour')
  assert.equal(fs.statSync(state).mode & 0o777,0o600)
  assert.equal(JSON.parse(fs.readFileSync(state)).changes.length,1)
  assert.equal(tick('more'),'continue')
  assert.equal(JSON.parse(fs.readFileSync(state)).changes.length,2)
  assert.equal(tick('finish'),'in-review')
  assert.equal(JSON.parse(fs.readFileSync(state)),null)
  const scores=JSON.parse(fs.readFileSync(join(home,'code/juicec231-lab-agentboard/BOARD/scores.json')))
  assert.deepEqual(scores.tickets['7'].checks,['checked'])
  assert.equal(summarizeScores(scores).byComplexity.unknown.tickets,1)
  assert.equal(git(dir,'status','--porcelain'),'')
  assert.equal(git(dir,'show','HEAD:a.txt'),'start\npartial')
  assert.equal(git(dir,'show','HEAD:new.txt'),'extra')
})

for(const drift of ['content','branch','HEAD','index']) test('no second worker after drift in '+drift,()=>{
  const {home,dir,git,tick}=fixture()
  assert.equal(tick('limit'),'limit-retry-next-hour')
  if(drift==='content') fs.appendFileSync(join(dir,'a.txt'),'external text\n')
  if(drift==='branch') git(dir,'switch','-c','codex/7-other')
  if(drift==='HEAD') git(dir,'commit','--allow-empty','-m','external')
  if(drift==='index') git(dir,'add','a.txt')
  const before=git(dir,'status','--porcelain')
  assert.equal(tick('finish'),'decision-needed')
  const msg=fs.readFileSync(join(home,'patches'),'utf8')
  assert.match(msg,/## Decision needed/)
  assert.ok(msg.includes({content:'SHA-256 a.txt',branch:'ветка',HEAD:'HEAD',index:'индекс'}[drift]))
  assert.ok(!msg.includes('external text'))
  assert.equal(fs.readFileSync(join(home,'calls'),'utf8'),'started\n')
  assert.equal(git(dir,'status','--porcelain'),before)
})

function checkpointFixture(home,dir) {
  const script=join(process.cwd(),'tools/codex-hourly.mjs')
  const env={HOME:home,PATH:process.env.PATH,USER:'fixture',AGENTBOARD_KEY:'fixture-key'}
  return JSON.parse(execFileSync(process.execPath,['--import',join(home,'board.mjs'),script,'--checkpoint','7'],
    {cwd:dir,env,encoding:'utf8',stdio:'pipe'})).status
}

test('interactive checkpoint selects the registered branch with staged files among two candidates',()=>{
  const {home,dir,git,tick,state}=fixture()
  const other=join(home,'code/old-proposal')
  git(dir,'worktree','add','-b','codex/7-proposal',other)
  fs.appendFileSync(join(dir,'a.txt'),'prepared\n')
  fs.writeFileSync(join(dir,'new.txt'),'reviewed\n')
  git(dir,'add','a.txt','new.txt')
  assert.equal(checkpointFixture(home,dir),'checkpoint-saved')
  assert.equal(JSON.parse(fs.readFileSync(state)).changes.length,2)
  assert.throws(()=>checkpointFixture(home,other))
  assert.equal(tick('finish'),'in-review')
  assert.equal(git(dir,'show','HEAD:a.txt'),'start\nprepared')
  assert.equal(git(other,'show','HEAD:a.txt'),'start')
  assert.equal(git(dir,'status','--porcelain'),'')
})

test('ambiguity is reported when no checkpoint exists, even if one branch is named hourly',()=>{
  const {home,dir,git,tick}=fixture()
  git(dir,'worktree','add','-b','codex/7-old',join(home,'code/old-proposal'))
  assert.equal(tick('finish'),'decision-needed')
  assert.match(fs.readFileSync(join(home,'patches'),'utf8'),/несколько веток/)
  assert.ok(!fs.existsSync(join(home,'calls')))
})

test('edits after interactive staging stop the worker and leave the index intact',()=>{
  const {home,dir,git,tick}=fixture()
  fs.appendFileSync(join(dir,'a.txt'),'prepared\n')
  git(dir,'add','a.txt')
  checkpointFixture(home,dir)
  fs.appendFileSync(join(dir,'a.txt'),'other change\n')
  assert.equal(tick('finish'),'decision-needed')
  assert.match(fs.readFileSync(join(home,'patches'),'utf8'),/SHA-256 a.txt/)
  assert.equal(git(dir,'show',':a.txt'),'start\nprepared')
  assert.ok(!fs.existsSync(join(home,'calls')))
})
