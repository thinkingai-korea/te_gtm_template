// 브라우저 시험: template.tpl 의 샌드박스 코드를 GTM API 흉내로 실제 Chrome 에서 돌린다.
//
// 돌리기(저장소 루트에서, Node 18+):
//   npm i --no-save playwright-core
//   node tests/browser-harness.js template.tpl "<chrome 또는 chrome-headless-shell 실행 파일 경로>"
//   종료 코드 0 = 모두 통과. 포트 18090 을 쓴다.
//   S9~S12 는 2026-12-19 새 눈 검토에서 나온 결함(두 번째 init 의 모듈 무시, 파일 실패 때 실험 이벤트 없음, 운영 결과 합쳐짐)의 재현 시험이다.
//
// - 분석 SDK 는 jsdelivr, 모듈 SDK 는 배포한 sdk.apps.thinkingai.io 에서 실제로 받는다.
// - 수집 서버는 가짜 도메인(receiver.test.invalid)으로 두고 모두 가로챈다 — 실제 수집 서버로 아무것도 나가지 않는다.
// - 한계: GTM 이 샌드박스 함수를 페이지로 넘길 때의 변환은 흉내 내지 못한다(실제 GTM 시험이 따로 필요).
const { chromium } = require('playwright-core');
const fs = require('fs');
const http = require('http');

const TPL = process.argv[2];
const CHROME = process.argv[3];
const src = fs.readFileSync(TPL, 'utf8');
const sandbox = src.split(/^___SANDBOXED_JS_FOR_WEB_TEMPLATE___\n/m)[1].split(/^___WEB_PERMISSIONS___\n/m)[0];

const page_html = `<!doctype html><html><head><title>harness</title></head><body><script>
window.__calls = [];
const __storage = {};
const __scriptCache = {};
window.__initConfigs = {};
function __resolve(p) { const parts = p.split('.'); let obj = window; for (const k of parts.slice(0, -1)) { obj = obj == null ? undefined : obj[k]; } return [obj, parts[parts.length - 1]]; }
function __require(name) {
  switch (name) {
    // GTM 과 같게: cacheToken 이 같으면 스크립트를 한 번만 만들고, 뒤 호출은 결과를 기다렸다 같은 콜백을 받는다
    case 'injectScript': return (url, ok, fail, token) => {
      const c = token ? (__scriptCache[token] = __scriptCache[token] || { state: 'new', waiters: [] }) : { state: 'new', waiters: [] };
      if (c.state === 'loaded') { setTimeout(ok, 0); return; }
      if (c.state === 'failed') { setTimeout(fail, 0); return; }
      c.waiters.push([ok, fail]);
      if (c.state === 'loading') return;
      c.state = 'loading';
      __calls.push(['inject', url]);
      const s = document.createElement('script'); s.src = url;
      s.onload = () => { c.state = 'loaded'; c.waiters.forEach((w) => w[0]()); };
      s.onerror = () => { c.state = 'failed'; c.waiters.forEach((w) => w[1]()); };
      document.head.appendChild(s);
    };
    case 'callInWindow': return (p, ...args) => { __calls.push(['call', p]); if (p === 'TDExperiment.init' || p === 'TDStrategy.init') window.__initConfigs[p] = args[0]; const [obj, k] = __resolve(p); const fn = obj == null ? undefined : obj[k]; if (typeof fn !== 'function') { __calls.push(['call-missing', p]); return undefined; } return fn.apply(obj, args); };
    case 'copyFromWindow': return (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), window);
    case 'setInWindow': return (p, v, override) => { const [obj, k] = __resolve(p); if (obj == null) return false; if (override || obj[k] === undefined) { obj[k] = v; return true; } return false; };
    case 'logToConsole': return (...a) => console.log(...a);
    case 'makeNumber': return (v) => Number(v);
    case 'templateStorage': return { getItem: (k) => __storage[k], setItem: (k, v) => { __storage[k] = v; } };
    case 'getUrl': return () => location.href;
    case 'readTitle': return () => document.title;
    case 'getReferrerUrl': return () => document.referrer;
    case 'copyFromDataLayer': return () => undefined;
    case 'createQueue': return (n) => { window[n] = window[n] || []; return (v) => window[n].push(v); };
    default: throw new Error('mock missing: ' + name);
  }
}
window.__SANDBOX = ${JSON.stringify(sandbox)};
window.runTag = (data) => new Promise((resolve) => {
  data.gtmOnSuccess = () => resolve('success');
  data.gtmOnFailure = () => resolve('failure');
  new Function('require', 'data', window.__SANDBOX)(__require, data);
});
</script></body></html>`;

const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page_html); });

const INIT = {
  tagType: 'init', appId: 'test_app_id', serverUrl: 'https://receiver.test.invalid/sync_js',
  sdkUrl: 'https://cdn.jsdelivr.net/npm/thinkingdata-browser', instanceName: 'ta', enableLogging: true,
};

let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!cond) failures++;
}

async function newPage(browser, opts = {}) {
  const ctx = await browser.newContext();
  const receiver = [];
  await ctx.route('**://receiver.test.invalid/**', (route) => {
    const url = route.request().url();
    receiver.push(url);
    // 실제 서버 모양: 구성 센터 실패는 code -1(SDK 가 실패 콜백을 부르는 범위), 분석 SDK 설정은 data 포함.
    // HTTP 4xx·5xx 를 주면 SDK 는 실패 콜백을 부르지 않는다(요청 함수가 2xx·304 에서만 끝남). README·도움말에도 그렇게 적었다.
    if (url.includes('/v1/remote-config/get') || url.includes('/v1/remote-config/debug')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":-1,"msg":"mock fail"}' });
    if (url.includes('/v1/remote-config/config')) return route.fulfill({ status: 500, body: 'mock' });
    if (url.includes('/config?appid=')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":0,"data":{"disable_event_list":[]}}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":0}' });
  });
  if (opts.blockStrategy) await ctx.route('**/web/strategy/**', (route) => route.abort());
  if (opts.blockRemoteConfig) await ctx.route('**/web/remoteconfig/**', (route) => route.abort());
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(m.text()));
  page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message));
  await page.goto('http://localhost:18090/');
  return { ctx, page, receiver, logs };
}

const waitEvent = (page, ev, ms = 15000) => page.waitForFunction((e) => (window.dataLayer || []).some((x) => x && x.event === e), ev, { timeout: ms }).then(() => true, () => false);
const injects = (page) => page.evaluate(() => window.__calls.filter((c) => c[0] === 'inject').map((c) => c[1]));
const events = (page) => page.evaluate(() => (window.dataLayer || []).map((x) => x && x.event));

(async () => {
  // S0: 모듈 묶음 표시 조건. GTM 은 숨은 필드 값을 저장하지 않는다 — useSubInstance 값이 없는 옛 태그(하위 인스턴스 옵션 전 템플릿으로 만든 것)에서도
  // 모듈 묶음이 보이려면 [useSubInstance EQUALS false] 가 아니라 [NOT_EQUALS true] 여야 한다(2026-12-19 GTM API 로 두 조건 비교 확인).
  {
    const params = JSON.parse(src.split(/^___TEMPLATE_PARAMETERS___\n/m)[1].split(/\n\n\n___/)[0]);
    const find = (list) => { for (const p of list) { if (p.name === 'modulesGroup') return p; if (p.subParams) { const f = find(p.subParams); if (f) return f; } } return null; };
    const g = find(params);
    const cond = JSON.stringify(g && g.enablingConditions);
    check('S0 모듈 묶음 조건 = useSubInstance NOT_EQUALS true', cond === JSON.stringify([{ paramName: 'useSubInstance', paramValue: true, type: 'NOT_EQUALS' }]), cond);
  }
  await new Promise((r) => server.listen(18090, r));
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    // S1: 두 모듈 켜기, 구성 센터가 500 → 순서·주소·실패 콜백
    {
      const { ctx, page, receiver, logs } = await newPage(browser);
      const r = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true, enableStrategy: true });
      check('S1 init 태그 성공', r === 'success', r);
      const inj = await injects(page);
      check('S1 불러온 순서 = 분석 → 구성 센터 → 실험 → 운영', JSON.stringify(inj) === JSON.stringify([
        'https://cdn.jsdelivr.net/npm/thinkingdata-browser',
        'https://sdk.apps.thinkingai.io/web/remoteconfig/1.3.0/tdremoteconfig.umd.min.js',
        'https://sdk.apps.thinkingai.io/web/experiment/1.0.0/tdexperiment.umd.min.js',
        'https://sdk.apps.thinkingai.io/web/strategy/1.3.0/tdstrategy.umd.min.js']), JSON.stringify(inj));
      const calls = await page.evaluate(() => window.__calls.filter((c) => c[0] !== 'inject').map((c) => c.join(':')));
      check('S1 TDExperiment.init · TDStrategy.init 호출, 빠진 함수 없음', calls.includes('call:TDExperiment.init') && calls.includes('call:TDStrategy.init') && !calls.some((c) => c.startsWith('call-missing')), calls.join(' '));
      check('S1 te_experiment_error (onFetchFailure 콜백 → dataLayer)', await waitEvent(page, 'te_experiment_error'));
      const errEv = await page.evaluate(() => window.dataLayer.find((x) => x.event === 'te_experiment_error'));
      check('S1 실패 이유가 dataLayer 에 실림', errEv && errEv.te_experiment_error && errEv.te_experiment_error.code === -1, JSON.stringify(errEv));
      const rc = receiver.filter((u) => u.includes('/v1/remote-config/'));
      check('S1 구성 센터 요청 주소에 /sync_js 가 없음', rc.length > 0 && rc.every((u) => u.startsWith('https://receiver.test.invalid/v1/remote-config/')), rc.join(' '));
      check('S1 실험 모듈 표시 te_experiment_module = true', (await page.evaluate(() => window.te_experiment_module)) === true);
      check('S1 tdanalytics2024 === thinkingdata', await page.evaluate(() => window.tdanalytics2024 === window.thinkingdata));
      check('S1 페이지 오류 없음', !logs.some((l) => l.startsWith('PAGEERROR')), logs.filter((l) => l.startsWith('PAGEERROR')).join(' | '));

      // S2: 실험 값 읽기 → dataLayer (값이 없으면 형식별 기본값)
      const r2 = await page.evaluate(() => window.runTag({ tagType: 'experimentValue', enableLogging: true, experimentEventName: 'te_experiment_value', experimentKeys: [
        { featureKey: 'btn', valueType: 'string' }, { featureKey: 'n', valueType: 'number' }, { featureKey: 'b', valueType: 'boolean' }, { featureKey: 'j', valueType: 'json' }] }));
      const last = await page.evaluate(() => window.dataLayer.filter((x) => x.event === 'te_experiment_value').pop());
      check('S2 실험 값 태그 성공 · dataLayer 값', r2 === 'success' && JSON.stringify(last) === JSON.stringify({ event: 'te_experiment_value', te_experiment: { btn: '', n: 0, b: false, j: {} } }), r2 + ' ' + JSON.stringify(last));
      const r3 = await page.evaluate(() => window.runTag({ tagType: 'experimentExposure', exposureFeatureKey: 'btn', enableLogging: true }));
      check('S2 실험 노출 태그 성공', r3 === 'success', r3);
      const r3b = await page.evaluate(() => window.runTag({ tagType: 'experimentValue', enableLogging: true, experimentKeys: [] }));
      check('S2 피처가 없으면 실패', r3b === 'failure', r3b);

      // S6: init 을 한 번 더 → 모듈을 다시 불러오지 않음
      const before = (await injects(page)).length;
      const r4 = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true, enableStrategy: true });
      check('S6 두 번째 init 성공 · 모듈 다시 안 불러옴', r4 === 'success' && (await injects(page)).length === before, `${r4} ${before}→${(await injects(page)).length}`);
      await ctx.close();
    }
    // S3: 운영 SDK 를 못 받으면 te_module_error, init 은 성공, 실험은 그대로
    {
      const { ctx, page } = await newPage(browser, { blockStrategy: true });
      const r = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true, enableStrategy: true });
      const errs = await page.evaluate(() => window.dataLayer.filter((x) => x.event === 'te_module_error').map((x) => x.te_module_error.module));
      check('S3 운영 SDK 실패 → te_module_error(TDStrategy), init 성공', r === 'success' && JSON.stringify(errs) === '["TDStrategy"]', `${r} ${JSON.stringify(errs)}`);
      check('S3 실험 모듈은 정상 초기화', (await page.evaluate(() => window.te_experiment_module)) === true);
      await ctx.close();
    }
    // S4: 모듈 끔 → 예전과 같음(분석 SDK 만)
    {
      const { ctx, page } = await newPage(browser);
      const r = await page.evaluate((d) => window.runTag(d), { ...INIT });
      const inj = await injects(page);
      const ev = await events(page);
      check('S4 모듈 끔: 분석 SDK 만 불러옴, te_ 이벤트 없음', r === 'success' && inj.length === 1 && !ev.some((e) => e && e.startsWith('te_')), `${r} ${JSON.stringify(inj)} ${JSON.stringify(ev)}`);
      const r2 = await page.evaluate(() => window.runTag({ tagType: 'track', instanceNameOther: 'ta', trackEventName: 'harness_event', enableLogging: true }));
      check('S4 기존 track 태그 그대로 성공', r2 === 'success', r2);
      // S5: 실험 모듈 없이 실험 태그 → 실패
      const r3 = await page.evaluate(() => window.runTag({ tagType: 'experimentValue', experimentKeys: [{ featureKey: 'btn', valueType: 'string' }] }));
      check('S5 실험 모듈 없이 실험 값 태그 → 실패', r3 === 'failure', r3);
      await ctx.close();
    }
    // S7: 실험만 켜기 → 운영 SDK 는 안 불러옴
    {
      const { ctx, page } = await newPage(browser);
      const r = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true });
      const inj = await injects(page);
      check('S7 실험만: 운영 SDK 안 불러옴', r === 'success' && inj.length === 3 && !inj.some((u) => u.includes('/strategy/')), JSON.stringify(inj));
      await ctx.close();
    }
    // S8: 운영만 + 테스트 발송 → TDStrategy 만, debug 주소로 요청
    {
      const { ctx, page, receiver } = await newPage(browser);
      const r = await page.evaluate((d) => window.runTag(d), { ...INIT, enableStrategy: true, strategyDebugMode: true });
      const inj = await injects(page);
      await page.waitForTimeout(3000);
      const rc = receiver.filter((u) => u.includes('/v1/remote-config/'));
      check('S8 운영만: 실험 SDK 안 불러옴', r === 'success' && inj.length === 3 && !inj.some((u) => u.includes('/experiment/')), JSON.stringify(inj));
      check('S8 테스트 발송: 구성 센터 debug 주소 사용', rc.some((u) => u.includes('/v1/remote-config/debug')), rc.join(' '));
      await ctx.close();
    }
    // S9: 모듈 끈 init 뒤 같은 이름 init 으로 실험 켜기 → 실험이 붙는다(검토 결함 3a)
    {
      const { ctx, page } = await newPage(browser);
      const r1 = await page.evaluate((d) => window.runTag(d), { ...INIT });
      const r2 = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true });
      const inj = await injects(page);
      check('S9 두 번째 init 으로 실험 켜기 → 실험 SDK 붙음', r1 === 'success' && r2 === 'success' && inj.some((u) => u.includes('/experiment/')) && (await page.evaluate(() => window.te_experiment_module)) === true, `${r1} ${r2} ${JSON.stringify(inj)}`);
      await ctx.close();
    }
    // S10: 실험만 켠 init 뒤 다른 init 으로 운영 켜기 → 운영이 붙고, 구성 센터·실험은 다시 안 불러온다(검토 결함 3b)
    {
      const { ctx, page } = await newPage(browser);
      const r1 = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true });
      const r2 = await page.evaluate((d) => window.runTag(d), { ...INIT, enableStrategy: true });
      const inj = await injects(page);
      const calls = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'call' && c[1].endsWith('.init') && c[1] !== 'thinkingdata.init').map((c) => c[1]));
      check('S10 뒤 init 의 운영 붙음, 구성 센터 한 번만, 실험 init 한 번만', r1 === 'success' && r2 === 'success' && inj.filter((u) => u.includes('/strategy/')).length === 1 && inj.filter((u) => u.includes('/remoteconfig/')).length === 1 && JSON.stringify(calls) === '["TDExperiment.init","TDStrategy.init"]', `${r1} ${r2} ${JSON.stringify(inj)} ${JSON.stringify(calls)}`);
      await ctx.close();
    }
    // S11: 구성 센터 파일을 못 받으면 실험을 켠 경우 te_experiment_error 도 보낸다(검토 결함 1)
    {
      const { ctx, page } = await newPage(browser, { blockRemoteConfig: true });
      const r = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true });
      const ev = await page.evaluate(() => window.dataLayer.filter((x) => x.event === 'te_experiment_error').map((x) => x.te_experiment_error.code));
      check('S11 구성 센터 파일 실패 → te_experiment_error(module_load_failed), init 성공', r === 'success' && JSON.stringify(ev) === '["module_load_failed"]', `${r} ${JSON.stringify(ev)}`);
      await ctx.close();
    }
    // S12: 콜백 → dataLayer. 운영 트리거는 앞 작업 값이 남지 않게 te_strategy 를 비운 뒤 보낸다(검토 결함 2)
    {
      const { ctx, page } = await newPage(browser);
      await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true, enableStrategy: true });
      await page.evaluate(() => { window.__initConfigs['TDExperiment.init'].onFetchSuccess(); });
      check('S12 실험 onFetchSuccess → te_experiment_ready', await waitEvent(page, 'te_experiment_ready', 2000));
      const tail = await page.evaluate(() => { window.__initConfigs['TDStrategy.init'].triggerListener({ taskId: 't2', content: { title: 'b' } }); return window.dataLayer.slice(-2); });
      check('S12 운영 트리거 → {te_strategy:null} 다음 te_strategy_trigger', JSON.stringify(tail) === JSON.stringify([{ te_strategy: null }, { event: 'te_strategy_trigger', te_strategy: { taskId: 't2', content: { title: 'b' } } }]), JSON.stringify(tail));
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
})();
