const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const { personaRouter } = require('../dist/persona-admin');

const summary = {
  calls: 2, actual_cost_usd: .002, actual_cost_calls: 1, estimated_only_usd: null, unknown_cost_calls: 1,
  avg_tokens: { input_tokens: 100, cached_tokens: 50, output_tokens: 30, reasoning_tokens: 20, total_tokens: 130 },
  token_coverage: { input_tokens: 1, cached_tokens: 1, output_tokens: 1, reasoning_tokens: 1, total_tokens: 1 },
  cache_rate: .5, cache_coverage_calls: 1, latency_ms: { p50: 100, p90: 200, p95: 250, p99: 300 },
  regenerations: 1, generated_unsent: 1, partial: 0, pending: 0, error_rate: .5,
  consultations: 1, completed_consultations: 1, actual_cost_per_consultation: .002, actual_cost_per_hour: .004,
  consultation_cost_coverage_calls: 1, consultation_cost_total_calls: 2, takeover_rate: 0,
};
const data = { period: 'month', timezone: 'Europe/Paris', first_observed_at: null, health: { last_error: null },
  summary, periods: { day: summary, week: summary, month: summary }, daily: [{ date: '2026-12-06', ...summary }],
  by_kind: { main: summary }, pipeline: { generation: { samples: 2, ...summary.latency_ms } } };

async function backend() {
  const app = express();
  app.use('/api/admin/persona', personaRouter((req,res,next) => req.get('x-test-admin') === 'yes' ? next() : res.status(401).json({error:'Non autorisé.'})));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/admin/persona/laura`;
  const nativeFetch = global.fetch, savedURL = process.env.LAURA_CONTROL_URL;
  const secret = 'test-control-secret-never-returned';
  process.env.LAURA_CONTROL_URL = `https://laura.test/${secret}`;
  const forwarded = []; let mode = 'ok';
  global.fetch = async (url, opts) => {
    if (!String(url).startsWith('https://laura.test/')) return nativeFetch(url, opts);
    forwarded.push({url,opts});
    if (mode === 'network') throw Error('failed URL with ' + secret);
    if (mode === '404') return new Response('Not found at '+secret,{status:404});
    if (mode === '500') return new Response(JSON.stringify({error:secret}),{status:500});
    if (mode === 'bad') return new Response('<html>'+secret+'</html>',{status:200});
    return new Response(JSON.stringify(data),{status:200});
  };
  const request = (path, method='GET', authorized=true) => nativeFetch(endpoint+path,{method,headers:authorized?{'x-test-admin':'yes'}:{}});
  try {
    let r = await request('/analytics','GET',false);
    assert.equal(r.status,401); assert.equal(forwarded.length,0);
    for (const period of ['day','week','month']) {
      r = await request('/analytics?period='+period);
      assert.equal(r.status,200); assert.equal(r.headers.get('cache-control'),'no-store');
      assert.deepEqual(await r.json(),data);
      const call=forwarded.at(-1);
      assert.equal(call.url,`https://laura.test/${secret}/api/analytics?period=${period}`);
      assert.equal(call.opts.method,'GET'); assert.equal(call.opts.body,undefined);
      assert.equal(call.opts.redirect,'error');
    }
    // Plateforme : Stella passe par l'onglet /stella/ du même lien ; Laura reste à la racine.
    r = await request('/analytics?period=week&site=stella');
    assert.equal(r.status,200); assert.equal(forwarded.at(-1).url,`https://laura.test/${secret}/stella/api/analytics?period=week`);
    await request('/analytics?period=day&site=laura');
    assert.equal(forwarded.at(-1).url,`https://laura.test/${secret}/api/analytics?period=day`);
    await request('/credits?site=stella');
    assert.equal(forwarded.at(-1).url,`https://laura.test/${secret}/stella/api/credits`);
    await request('/credits');
    assert.equal(forwarded.at(-1).url,`https://laura.test/${secret}/api/credits`);
    const before=forwarded.length;
    for (const query of ['?period=bad','?period=day&period=week','?period[other]=day','?period=day&path=/pause','?site=autre','?period=day&site=stella&site=laura','?site=../pause']) {
      assert.equal((await request('/analytics'+query)).status,400);
    }
    for (const query of ['?site=autre','?site=stella&x=1']) assert.equal((await request('/credits'+query)).status,400);
    for (const [path,method] of [['/analytics','POST'],['/pause','POST'],['/resume','POST'],['/state','GET'],['/analytics/anything','GET']]) {
      assert.equal((await request(path,method)).status,404);
    }
    assert.equal(forwarded.length,before);
    for (const [failure,status] of [['404',503],['500',503],['bad',502],['network',502]]) {
      mode=failure; r=await request('/analytics');
      assert.equal(r.status,status);
      const body=await r.text(); assert.ok(!body.includes(secret));
      if (failure==='404') assert.equal(JSON.parse(body).code,'ANALYTICS_NOT_INSTALLED');
    }
  } finally {
    global.fetch=nativeFetch;
    if(savedURL===undefined)delete process.env.LAURA_CONTROL_URL;else process.env.LAURA_CONTROL_URL=savedURL;
    server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
  }
}

class Element {
  constructor(){this.hidden=false;this.disabled=false;this.value='';this.textContent='';this.children=[]}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
}
async function frontend(){
  const html=fs.readFileSync('public/laura-analytics.html','utf8');
  assert.ok(html.includes('href="/admin"')); assert.ok(!html.includes('<iframe'));
  assert.ok(fs.readFileSync('public/admin.html','utf8').includes('href="/laura-analytics"'));
  const elements=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  elements.period.value='month';elements.analyticsData.hidden=true;elements.unavailable.hidden=true;
  const requests=[],location={href:''};
  const context={document:{getElementById:id=>elements[id],createElement:()=>new Element()},location,AbortController,
    fetch:(url,opts)=>new Promise(resolve=>requests.push({url,opts,reply:(body,status=200)=>resolve({ok:status===200,status,json:async()=>body})}))};
  vm.createContext(context);vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],context);
  const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve()};
  assert.equal(elements.analyticsData.hidden,true);
  assert.equal(requests[0].url,'/api/admin/persona/laura/analytics?period=month');
  assert.equal(requests[0].opts.credentials,'same-origin');
  requests[0].reply({error:'La collecte doit être activée.'},503);await flush();
  assert.equal(elements.analyticsData.hidden,true);assert.equal(elements.unavailable.hidden,false);
  assert.equal(elements.unavailableMessage.textContent,'La collecte doit être activée.');
  elements.refresh.onclick();requests[1].reply(data);await flush();
  assert.equal(elements.analyticsData.hidden,false);assert.equal(elements.unavailable.hidden,true);
  assert.equal(elements.metrics.children.length,13);
  assert.equal(elements.metrics.children[0].children[0].textContent,'0,002 $');
  assert.equal(elements.metrics.children[1].children[0].textContent,'—','Missing cost must not turn into zero');
  elements.period.value='week';elements.period.onchange();
  elements.period.value='day';elements.period.onchange();
  assert.equal(requests[2].opts.signal.aborted,true);
  requests[3].reply({...data,summary:{...summary,calls:0}});await flush();
  assert.equal(elements.emptyMessage.hidden,false);
  requests[2].reply({error:'Ancienne erreur'},503);await flush();
  assert.equal(elements.unavailable.hidden,true,'Stale request cannot replace newer data');
  elements.refresh.onclick();requests[4].reply({error:'Connexion impossible'},502);await flush();
  assert.equal(elements.analyticsData.hidden,true,'Never retain misleading stale numbers on failure');
  elements.refresh.onclick();requests[5].reply({},401);await flush();
  assert.equal(location.href,'/admin');
  // Filtre Plateforme : Stella seule, puis les deux (le détail demande de choisir une plateforme, sans requête).
  elements.platform.value='stella';elements.platform.onchange();
  assert.equal(requests[6].url,'/api/admin/persona/laura/analytics?period=day&site=stella');
  requests[6].reply(data);await flush();
  assert.equal(elements.analyticsData.hidden,false);assert.equal(elements.pickNote.hidden,true);
  assert.ok(elements.detailTitle.textContent.endsWith('de Stella'));
  elements.platform.value='all';elements.platform.onchange();await flush();
  assert.equal(requests.length,7);
  assert.equal(elements.analyticsData.hidden,true);assert.equal(elements.pickNote.hidden,false);
  const page=html.replace(/\s+/g,' ');
  assert.ok(/<option value="all" selected>Les deux<\/option>/.test(page),'Both platforms by default');
  assert.ok(page.includes("'&site=stella'")&&page.includes('id="overview"'));
}

(async()=>{await backend();await frontend();console.log('Laura Analytics: admin authentication, read-only relay, secret handling, unavailable/empty data and period changes passed.');})()
  .catch(e=>{console.error(e);process.exitCode=1});
