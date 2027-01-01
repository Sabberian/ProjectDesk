const test=require('node:test'),assert=require('node:assert/strict');
const {Builds}=require('../lib/builds.cjs'),{cleanRecipe}=require('../lib/tools-config.cjs'),{assess}=require('../lib/recipe-contract.cjs');
const contract={argv:['build.js','--price',{min:1,max:90}],measurements:[{id:'cost',unit:'xp_points',expected:30}]};
const recipe={id:'demo',command:'$node',name:'test',args:['build.js','--price','30'],contract};
test('unknown flags cannot create jobs or write a profile',()=>{
 const b=new Builds({}),store={root:'fixture',project(){throw Error('touched store')}};
 for(const args of [['--dry-run'],['build.js','--dry-run','30'],['build.js','--price','91']])assert.throws(()=>b.start(store,{...recipe,args}),/контракт/);
 assert.equal(b.active.size,0);
 assert.deepEqual(cleanRecipe(recipe).contract,contract);
});
test('price measured in points, not levels, with missing and duplicate observations rejected',()=>{
 const line='PD_MEASURE {"id":"cost","unit":"xp_points","value":30}';
 assert.equal(assess(contract,line)[0].status,'passed');
 assert.equal(assess(contract,line.replace('xp_points','level'))[0].status,'unit');
 assert.equal(assess(contract,line.replace('30','29'))[0].status,'value');
 assert.equal(assess(contract,'')[0].status,'missing');
 assert.throws(()=>assess(contract,line+'\n'+line));
});
