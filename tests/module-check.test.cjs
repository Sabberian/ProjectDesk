'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {check}=require('../lib/module-check.cjs');
test('CommonJS check reports the damaged declaration before writes without leaking content',()=>{
 const bad="const pattern = {\n pattern:'^[a-f0-9]{64}}),required:['taskId','version']};\n";
 for(const [text,enc] of [[bad,'utf8'],[Buffer.from(bad).toString('base64'),'base64']]){
  assert.throws(()=>check('files/x/mcp.cjs',text,enc),e=>/строка 2/.test(e.message)&&!e.message.includes('taskId'));
 }
});
test('CommonJS parsing never runs module code and leaves non-module fixtures alone',()=>{
 check('files/test.cjs','#!/usr/bin/env node\nthrow Error("must not run");require("./missing");');
 check('files/mcp.cjs',"const a={pattern:'^[a-f0-9]{64}$'};");
 check('files/negative.txt','const illegal = ;');
 check('files/mod.CJS','return 0;');
 assert.throws(()=>check('files/mod.CJS','}}'));
});
