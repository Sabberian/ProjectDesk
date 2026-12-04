const test=require('node:test'),assert=require('node:assert/strict');
const {policy}=require('../scripts/consent-bootstrap.cjs');
test('bootstrap sandbox never grants the external gate directory or network',()=>{
  const p=policy('C:/fixture/stage');
  assert.deepEqual(p.writableRoots,['C:/fixture/stage']);
  assert.equal(p.type,'workspaceWrite');assert.equal(p.networkAccess,false);
  assert.equal(p.excludeTmpdirEnvVar,true);assert.equal(p.excludeSlashTmp,true);
});
// Real isolation/lifecycle tests are mandatory; this policy check is not their substitute.
test('lost stdout in fault hook never escapes cleanup retry before real APIs resume',()=>{
  if(process.platform!=='win32')return;
  const result=require('node:child_process').execFileSync(process.env.PROJECT_DESK_PYTHON || 'python',['-B',require('node:path').join(__dirname,'fixtures/consent-bootstrap/supervisor-faults-test.py')],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.match(result,/SUPERVISOR_FAULT_STDOUT_WRITE_FLUSH_SAFE/);
});
