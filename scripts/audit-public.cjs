const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const rules=[
 ['github_token',/\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g],
 ['provider_key',/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b|\bAKIA[0-9A-Z]{16}\b|\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g],
 ['private_key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
 ['personal_home',/[A-Za-z]:[\\/]+Users[\\/]+(?!Public(?:[\\/]|\b)|Default(?:[\\/]|\b)|example(?:[\\/]|\b)|test(?:[\\/]|\b)|user(?:[\\/]|\b)|runneradmin(?:[\\/]|\b))[^\s\\/"'<>]+/gi],
 ['conversation_id',/\b01a[0-9a-f]{5}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi],
 ['credential_url',/https?:\/\/[^\s/@:"']+:[^\s/@"']+@[^\s/"']+/gi]
];
function forbidden(file){return /^(?:\.history|\.orchestrator|\.requests|\.tools|\.codex|\.work|work|dist|node_modules|chats|checkpoints|notes|knowledge|files)\//.test(file)||/(?:^|\/)(?:auth\.json|credentials\.json|settings\.json(?:\.previous)?|project\.json|IMPORT_REPORT\.json|LAST_CHAT_DIAGNOSIS\.json)$/.test(file)||/(?:^|\/)\.env(?:\..*)?$/.test(file)&&!file.endsWith('.env.example')||/\.(?:sqlite(?:-.*)?|db(?:-.*)?|pem|pfx|p12|key|log)$/.test(file);}
function inspect(file,buffer){const issues=[];if(forbidden(file))issues.push({rule:'private_file',file,line:1});const value=buffer.toString('utf8');for(const [name,re]of rules){re.lastIndex=0;let match;while((match=re.exec(value))!==null){if(name==='credential_url'&&/example\.(?:com|test)|\.example\b/.test(match[0]))continue;issues.push({rule:name,file,line:value.slice(0,match.index).split('\n').length});}}return issues;}
function audit(staged=false){const args=staged?['diff','--cached','--name-only','--diff-filter=ACMR','-z']:['ls-files','-z'];const names=execFileSync('git',args,{encoding:'utf8'}).split('\0').filter(Boolean),issues=[];for(const name of names){const bytes=execFileSync('git',['show',':'+name],{maxBuffer:16*1024*1024});issues.push(...inspect(name,bytes));}return {files:names.length,issues};}
if(require.main===module){try{const result=audit(process.argv.includes('--staged'));for(const issue of result.issues)console.error(issue.rule+': '+issue.file+':'+issue.line);if(result.issues.length){console.error('Public-content audit rejected '+result.issues.length+' finding(s). Values were redacted.');process.exitCode=1;}else console.log('Public-content audit passed: '+result.files+' files.');}catch(error){console.error('Unable to audit the Git index: '+error.message);process.exitCode=1;}}
module.exports={inspect,forbidden,audit};
