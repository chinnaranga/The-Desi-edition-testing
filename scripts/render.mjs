// Render service with optional persistent SQLite storage.
import {createServer} from 'node:http';
import {openDatabase} from './database.mjs';
import {databaseAdapter} from './sqlite.mjs';
import worker from '../dist/server/index.js';

const {MSG91_AUTHKEY,MSG91_WIDGET_ID,MSG91_TOKEN_AUTH,RENDER_EXTERNAL_HOSTNAME,PORT}=process.env;
if (![MSG91_AUTHKEY,MSG91_WIDGET_ID,MSG91_TOKEN_AUTH,RENDER_EXTERNAL_HOSTNAME].every(Boolean))
  throw new Error('Missing Render hostname or MSG91 configuration');
const origin='https://'+RENDER_EXTERNAL_HOSTNAME;
const db=openDatabase(process.env.DATABASE_PATH || ':memory:');
if (!process.env.DATABASE_PATH) console.warn('DATABASE_PATH is unset. Accounts and sessions will be lost on restart.');
const env={DB:databaseAdapter(db),MSG91_AUTHKEY,MSG91_WIDGET_ID,MSG91_TOKEN_AUTH};
createServer(async(req,res)=>{
  try {
    if(req.url==='/healthz') return res.writeHead(200).end('ok');
    if(req.headers.host!==RENDER_EXTERNAL_HOSTNAME || !req.url.startsWith('/')) return res.writeHead(403).end();
    const url=new URL(origin+req.url);
    const post=req.method==='POST' && ['/api/auth/msg91/verify','/api/auth/logout'].includes(url.pathname);
    if(req.method==='POST' && url.pathname==='/api/analytics/view') return res.writeHead(204).end();
    if(!post && !['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
    const headers=new Headers();
    for(const key of ['cookie','origin','content-type','x-csrf-token','accept','user-agent'])
      if(req.headers[key]) headers.set(key,req.headers[key]);
    // One shared rate limit for this single-tester service. Ignore forwarded identity.
    headers.set('CF-Connecting-IP','staging');
    const chunks=[];
    let size=0;
    if(post) for await(const chunk of req){
      size+=chunk.length;
      if(size>16384) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    const response=await worker.fetch(new Request(url,{method:req.method,headers,
      body:post?Buffer.concat(chunks):undefined}),env);
    const outgoing=Object.fromEntries(response.headers);
    if(response.headers.has('set-cookie')) outgoing['set-cookie']=response.headers.getSetCookie();
    res.writeHead(response.status,{...outgoing,'cache-control':'no-store','x-robots-tag':'noindex'});
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {res.writeHead(500).end('Staging request failed')}
}).listen(Number(PORT||10000),'0.0.0.0');
