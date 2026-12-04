const MAX_BYTES = 25 * 1024 * 1024;
const TYPE = 'application/vnd.projectdesk.artifact';
const MAX_METADATA = 12000;

function encodeWrite(root, session, args) {
  const {path, expectedHash, encoding = 'utf8', content} = args;
  const metadata = Buffer.from(JSON.stringify({root, session, path, expectedHash, encoding})).toString('base64');
  if (metadata.length > MAX_METADATA) throw Error('Слишком большой заголовок файла');
  if (typeof content !== 'string') throw Error('Ожидалось содержимое файла');
  const limit = encoding === 'base64' ? 4 * Math.ceil(MAX_BYTES / 3) : MAX_BYTES;
  if (Buffer.byteLength(content) > limit) throw Error('Максимальный размер — 25 MiB');
  return {headers: {'Content-Type': TYPE, 'X-Project-Desk-Artifact': metadata}, body: content};
}

async function readRequest(req) {
  req.setEncoding('utf8');
  if (req.headers['content-type'] !== TYPE) {
    let json = '';
    for await (const chunk of req) {
      json += chunk;
      if (json.length > 20000) throw Error('Слишком большой запрос');
    }
    return JSON.parse(json);
  }
  const header = req.headers['x-project-desk-artifact'];
  if (typeof header !== 'string' || header.length > MAX_METADATA) throw Error('Неверный заголовок файла');
  const {root, session, path, expectedHash, encoding} = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  if (!['utf8','base64'].includes(encoding)) throw Error('Неизвестная кодировка файла');
  const limit = encoding === 'base64' ? 4 * Math.ceil(MAX_BYTES / 3) : MAX_BYTES;
  if (Number(req.headers['content-length']) > limit) throw Error('Максимальный размер — 25 MiB');
  let bytes = 0;
  const parts = [];
  for await (const chunk of req) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > limit) throw Error('Максимальный размер — 25 MiB');
    parts.push(chunk);
  }
  return {root,session,action:'agentMutation',tool:'artifact_write',args:{path,expectedHash,encoding,content:parts.join('')}};
}
module.exports = {encodeWrite,readRequest};
