// Ephemeral local preview. Only OTP verification and sign-out accept writes.
import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
const config = process.argv.includes('--otp') ? parseEnv(readFileSync('.dev.vars','utf8')) : {};
const { MSG91_AUTHKEY, MSG91_WIDGET_ID, MSG91_TOKEN_AUTH } = config;
const db = new DatabaseSync(':memory:');
for (const migration of readdirSync('drizzle').filter(name=>name.endsWith('.sql')).sort()) {
  db.exec(readFileSync('drizzle/'+migration,'utf8'));
}
const feed = process.argv[2] && process.argv[2] !== '--otp' ? JSON.parse(readFileSync(process.argv[2],'utf8')).stories : [];
const insert = db.prepare('INSERT OR IGNORE INTO scheduled_news(id,category,edition_day,published_at,article) VALUES(?,?,?,?,?)');
for (const item of feed) {
  if (item.regional && !item.body) item.body = item.summary.map(text=>[text]);
  insert.run(item.id,item.cat,item.publishedOn,item.publishedAt||0,JSON.stringify({...item,status:'published'}));
}
import { databaseAdapter } from './sqlite.mjs';
const DB = databaseAdapter(db);
const port = MSG91_AUTHKEY ? 8494 : 8493;
const origin = 'http://127.0.0.1:'+port;
createServer(async (req,res)=>{
  try {
    if(req.headers.host !== '127.0.0.1:'+port || !req.url.startsWith('/')) return res.writeHead(403).end();
    const post = req.method === 'POST' && ['/api/auth/msg91/verify','/api/auth/logout'].includes(req.url);
    if(!['GET','HEAD'].includes(req.method) && !post) return res.writeHead(req.url==='/api/analytics/view'?204:405).end();
    const worker=(await import('../dist/server/index.js?v='+statSync('dist/server/index.js').mtimeMs)).default;
    const headers=new Headers(req.headers);
    headers.set('CF-Connecting-IP','127.0.0.1');
    const request = new Request(origin+req.url,{method:req.method,headers,
      ...(post && {body:Readable.toWeb(req),duplex:'half'})});
    const response=await worker.fetch(request,{DB, MSG91_AUTHKEY, MSG91_WIDGET_ID, MSG91_TOKEN_AUTH});
    const outgoing=Object.fromEntries(response.headers);
    if(response.headers.has('set-cookie')) outgoing['set-cookie']=response.headers.getSetCookie();
    res.writeHead(response.status,{...outgoing,'cache-control':'no-store'});
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch(error){console.error(error.name);res.writeHead(500).end('Preview unavailable')}
}).listen(port,'127.0.0.1',()=>console.log(origin));
