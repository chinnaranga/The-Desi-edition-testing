import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import worker from '../dist/server/index.js';

const origin = 'https://edition.test';
const request = (path, env = {}, options = {}) => worker.fetch(new Request(origin + path, options), env);
const post = (data, headers = {origin}) => ({
  method:'POST', headers:{'Content-Type':'application/json', ...headers}, body:JSON.stringify(data),
});

test('public previews and sign-in for full articles', async () => {
  const path = '/article/visa-bulletin?lang=te';
  const redirect = await request(path);
  assert.equal(redirect.status,302);
  const login = new URL(redirect.headers.get('location'));
  assert.equal(login.pathname,'/login');
  assert.equal(login.searchParams.get('next'),path);
  assert.equal(login.searchParams.get('lang'),'te');
  assert.equal((await request('/api/articles/visa-bulletin')).status,401);
  const story = await request(path,{DESI_TRUST_PLATFORM_AUTH:'true'},{headers:{'oai-authenticated-user-id':'reader','oai-authenticated-user-email':'reader@example.test'}});
  assert.equal(story.status,200);
  assert.match(await story.text(), /వీసా/);
  assert.match(story.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal((await request('/article/missing')).status,404);
  for (const path of ['signup','login']) assert.equal((await request('/api/auth/'+path,{},post({}))).status,404);
  assert.equal((await request('/api/auth/msg91/verify',{},post({}))).status,403);
  assert.equal((await request('/api/editorial/review')).status,401);
  assert.equal((await request('/api/automation/publication-status')).status,403);
  assert.equal((await request('/sitemap.xml')).status,200);
});

function storage() {
  const sql = new DatabaseSync(':memory:');
  for (const file of readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort()) {
    sql.exec(readFileSync('drizzle/'+file,'utf8'));
  }
  return {
    prepare(query) {
      const stmt = sql.prepare(query);
      return {bind(...args) {
        return {
          first(key) { const row=stmt.get(...args); return key ? row?.[key] : row; },
          all() { return {results:stmt.all(...args)}; },
          run() { return {meta:stmt.run(...args)}; },
        };
      }};
    },
    batch(statements) {return statements.map(s=>s.all());},
  };
}

test('automation queues privately and only a reviewing editor can release or withdraw', async () => {
  const env = {DB:storage(), BUCKET:{get:async()=>null}, DESI_EDITOR_SERVICE_PROOF:'t'.repeat(64), DESI_EDITOR_EMAIL:'editor@example.test'};
  const editor = {origin,'oai-authenticated-user-id':'editor','oai-authenticated-user-email':env.DESI_EDITOR_EMAIL};
  const credentials = {'X-Desi-Editorial-Key':env.DESI_EDITOR_SERVICE_PROOF};
  const {day,hour} = await (await request('/api/automation/publication-status',env,{headers:credentials})).json();
  const pair = ['Briefing', 'వార్తలు'];
  const story = {cat:0, title:pair, summary:pair, why:pair, body:pair.map(p=>[p,p,p]), sources:[['Source','https://example.test/report']], featured:true};
  const submit = await request('/api/automation/publish-source-reports',env,post({day,hour,stories:[story]},credentials));
  const result = await submit.json();
  assert.equal(submit.status,200,JSON.stringify(result));
  const id = result.queued[0].id;
  const read = async () => (await request('/article/'+id,env)).status;
  const act = async (action,note) => (await request('/api/editorial/automation',env,post({action,id,note},editor))).status;
  assert.equal(await read(),404);
  assert.equal(await act('publish','Checked both versions'),401);
  env.DESI_TRUST_PLATFORM_AUTH='true';
  assert.equal(await act('publish',''),400);
  assert.equal(await act('publish','Checked both versions'),200);
  assert.equal(await read(),302);
  assert.equal((await request('/article/'+id,env,{headers:editor})).status,200);
  assert.equal((await request('/api/published-stories/'+id,env)).status,401);
  const feed = await (await request('/api/published-stories',env)).json();
  const preview = feed.stories.find(item=>item.id===id);
  assert.ok(preview);
  assert.equal('body' in preview,false);
  assert.equal(await act('unpublish'),200);
  assert.equal(await read(),404);
});

test('verified phone sign-in retires legacy sessions and requires provider identity', async t => {
  const DB = storage();
  const env = {DB, MSG91_AUTHKEY:'test-only'};
  const phone = '+919000000000';
  DB.prepare('INSERT INTO auth_users (id,phone,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
    .bind('legacy',phone,'Reader','disabled',1).run();
  DB.prepare('INSERT INTO auth_sessions VALUES (?,?,?,?,?)').bind('old','legacy','csrf',Date.now()+60000,1).run();
  const csrf = (await (await request('/api/session',env)).json()).csrfToken;
  const headers = {origin, Cookie:'__Host-desi_csrf='+csrf,'X-CSRF-Token':csrf};
  const verify = () => request('/api/auth/msg91/verify',env,post({accessToken:'test-verification-token'},headers));
  let verified = {};
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://control.msg91.com/api/v5/widget/verifyAccessToken');
    assert.equal(options.method,'POST');
    assert.equal(new Headers(options.headers).has('authkey'),false);
    assert.equal(options.redirect,'manual');
    assert.equal(options.headers['Content-Type'],'application/json');
    assert.deepEqual(JSON.parse(options.body),{authkey:env.MSG91_AUTHKEY,'access-token':'test-verification-token'});
    return Response.json({type:'success', ...verified});
  });
  const warn = t.mock.method(console,'warn',()=>{});
  assert.equal((await verify()).status,401);
  for (const [message,code,status] of [
    ['Invalid Authkey','AUTH_KEY',503],
    ['IP not whitelisted','IP_RESTRICTED',503],
    ['Access Token Already Verified','TOKEN_USED',401],
    ['Invalid Access Token','TOKEN_INVALID',401],
  ]) {
    verified = {type:'error',message:message+' private-value'};
    const rejected = await verify();
    assert.equal(rejected.status,status);
    assert.equal(rejected.headers.has('set-cookie'),false);
    assert.equal((await rejected.json()).code,code);
  }
  for (const [code,message,expected] of [
    ['201','AuthenticationFailure','AUTH_KEY'],
    [207,'Rejected','AUTH_KEY'],
    ['208','Rejected','IP_RESTRICTED'],
    [418,'AuthenticationFailure','IP_RESTRICTED'],
    ['private-value','Rejected','REJECTED'],
  ]) {
    verified = {type:'error',code,message};
    const rejected = await verify();
    assert.equal(rejected.status,503);
    assert.equal(rejected.headers.has('set-cookie'),false);
    assert.equal((await rejected.json()).code,expected);
  }
  assert.ok(!JSON.stringify(warn.mock.calls.map(c=>c.arguments)).includes('private-value'));
  verified = {message:phone.slice(1)};
  const response = await verify();
  assert.equal(response.status,200);
  const cookie = response.headers.getSetCookie().find(c=>c.startsWith('__Host-desi_session='));
  assert.match(cookie,/HttpOnly/);
  assert.match(cookie,/Secure/);
  assert.equal(DB.prepare('SELECT id FROM auth_sessions WHERE id=?').bind('old').first(),undefined);
  const session = await request('/api/session',env,{headers:{Cookie:cookie.split(';')[0]}});
  assert.equal((await session.json()).signedIn,true);
  const reader = {headers:{Cookie:cookie.split(';')[0]}};
  assert.equal((await request('/article/visa-bulletin',env,reader)).status,200);
  assert.equal((await request('/api/articles/visa-bulletin',env,reader)).status,200);
  verified = {message:'12025550123'};
  const us = await verify();
  assert.equal(us.status,200);
  assert.ok(DB.prepare('SELECT id FROM auth_users WHERE phone=?').bind('+12025550123').first());
  DB.prepare('DELETE FROM auth_rate_limits').bind().run();
  verified = {message:'442071234567'};
  assert.equal((await verify()).status,401);
  assert.equal(warn.mock.callCount(),11);
});

test('hosted identity is opt-in and reader and editor access stay separate', async () => {
  const env = {DESI_TRUST_PLATFORM_AUTH:'true', DESI_EDITOR_EMAIL:'editor@example.test'};
  const headers = {'oai-authenticated-user-id':'reader', 'oai-authenticated-user-email':'reader@example.test'};
  const session = await (await request('/api/session',env,{headers})).json();
  assert.equal(session.platformConfigured,true);
  assert.equal(session.platformSession,true);
  assert.equal(session.editor,false);
  assert.equal((await request('/editorial',env,{headers})).status,403);
  assert.equal((await request('/admin/analytics',env,{headers})).status,403);
  assert.equal((await request('/api/editorial/review',env,{headers})).status,403);
});

test('login permits hCaptcha resources without allowing inline scripts', async () => {
  const policy = (await request('/login')).headers.get('Content-Security-Policy');
  for (const name of ['script-src','frame-src','style-src','connect-src']) {
    const directive = policy.split(';').map(s=>s.trim()).find(s=>s.startsWith(name+' '));
    assert.ok(directive.split(' ').includes('https://hcaptcha.com'));
    assert.ok(directive.split(' ').includes('https://*.hcaptcha.com'));
    if (name === 'script-src') assert.doesNotMatch(directive, /unsafe-inline|unsafe-eval/);
  }
});

test('regional story sign-in retains Telugu and returns to the selected story', async () => {
  const DB = storage();
  const id = 'x-'+'a'.repeat(32);
  const path = '/ap-ts/'+id+'?lang=te';
  DB.prepare('INSERT INTO scheduled_news(id,category,edition_day,published_at,article) VALUES(?,?,?,?,?)')
    .bind(id,2,'2026-12-01',1,JSON.stringify({id,cat:2,body:[['English'],['తెలుగు']]})).run();
  const response = await request(path,{DB});
  assert.equal(response.status,302);
  const login = new URL(response.headers.get('location'));
  assert.equal(login.pathname,'/login');
  assert.equal(login.searchParams.get('next'),path);
  assert.equal(login.searchParams.get('lang'),'te');
});
