const test=require('node:test'),assert=require('node:assert/strict'),{summarize}=require('../lib/portfolio-summary.cjs');
test('coordinator overview excludes full goals, worker history and completed work',()=>{
 const work={id:'w',title:'Current',status:'active',phase:'implement',goal:'x'.repeat(30000)},pipeline={works:[work,{...work,id:'done',status:'done'}],decisions:[],suspended:false};
 const value=summarize({id:'p',name:'Project',root:'fixture'},pipeline,{enabled:false,jobs:[{id:'j',status:'paused',inbox:['x'.repeat(100000)],plan:{description:'y'.repeat(100000)}}]},{status:'idle'},null);
 assert.equal(value.pipeline.worksTotal,2);assert.equal(value.pipeline.works.length,1);assert.equal(value.pipeline.works[0].goal,undefined);assert.equal(value.team.jobs[0].inbox,undefined);assert.ok(JSON.stringify(value).length<1500);
});
