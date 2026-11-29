const {spawn}=require('node:child_process');
const path=require('node:path');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(require('electron'),[path.join(__dirname,'..')],{env,stdio:'inherit',windowsHide:true});
child.on('exit',code=>process.exit(code||0));child.on('error',e=>{console.error(e.message);process.exit(1);});
