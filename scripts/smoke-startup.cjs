const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {_electron} = require('playwright-core');
const {endpoint} = require('../lib/service-rpc.cjs');
const profile = path.join(__dirname, '.work/startup-' + randomUUID());
const key = 'a'.repeat(64);
fs.mkdirSync(path.join(profile, 'service'), {recursive:true});
fs.writeFileSync(path.join(profile, 'service', 'secret'), key);
let connectionCount = 0;
const calls = [];
const sockets = new Set();
const replies = {bootstrap:{settings:{},appVersion:'fixture'},projects:[]};
const server = net.createServer(socket => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  const attempt = ++connectionCount;
  require('node:readline').createInterface({input:socket}).on('line', line => {
    const message = JSON.parse(line);
    assert.equal(message.token, key);
    if (message.hello) {
      if (attempt > 1) setTimeout(()=>{if(!socket.destroyed)socket.write(JSON.stringify({hello:true,pid:process.pid})+'\n');},1800);
      return;
    }
    calls.push(message.method);
    socket.write(JSON.stringify({id:message.id,value:replies[message.method]})+'\n');
  });
});
(async () => {
  await new Promise((resolve,reject) => server.once('error',reject).listen(endpoint(profile),resolve));
  let app;
  try {
    const installed = process.env.DESK_STARTUP_INSTALLED;
    const launch = installed ? {executablePath:installed,args:[]} : {
      executablePath:require('electron'),
      args:[path.resolve(__dirname,'..')]
    };
    const env = {...process.env,PROJECT_DESK_USER_DATA:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.PROJECT_DESK_TEST_IN_PROCESS;
    app = await _electron.launch({...launch,env});
    const page = await app.firstWindow();
    await page.locator('#startup-status').waitFor({timeout:4000});
    assert.match(await page.locator('#startup-status').textContent(), /фоновой/);
    await page.getByText('Служба отвечает дольше обычного.',{exact:false}).waitFor({timeout:7500});
    await page.getByText('Ожидаем подтверждения подключения',{exact:false}).waitFor({timeout:1500});
    await page.locator('#startup-status').waitFor({state:'detached',timeout:10000});
    assert.equal(connectionCount,2);
    assert.equal(calls.filter(method=>method==='bootstrap').length,1);
    console.log('Delayed handshake recovered with one bootstrap and two connections');
  } finally {
    if(app) await app.close();
    for(const socket of sockets) socket.destroy();
    server.close();
  }
})().catch(error => {console.error(error);process.exitCode=1;});
