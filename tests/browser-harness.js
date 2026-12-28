// 브라우저 시험: template.tpl 의 샌드박스 코드를 GTM API 흉내로 실제 Chrome 에서 돌린다.
//
// 돌리기(저장소 루트에서, Node 18+):
//   npm i --no-save playwright-core
//   node tests/browser-harness.js template.tpl "<chrome 또는 chrome-headless-shell 실행 파일 경로>"
//   종료 코드 0 = 모두 통과. 포트 18090 을 쓴다.
//   S9~S12 는 2026-12-19 새 눈 검토에서 나온 결함(두 번째 init 의 모듈 무시, 파일 실패 때 실험 이벤트 없음, 운영 결과 합쳐짐)의 재현 시험이다.
//   S13~S19 는 고객 배포 준비(2026-12-19)에서 찾은 것: 운영 도달 이벤트·클라이언트 파라미터 태그, 로그인 뒤 실험 값 다시 받기, 권한.
//   S22~S24 는 2026-12-20 고객 배포 뒤 개선: SDK 를 받는 동안 실행된 이벤트 태그를 모아 뒀다가 init 뒤 보낸다(예전엔 실패해서 이벤트가 빠졌다).
//   S25~S26 은 같은 날 새 눈 검토에서 나온 것: 모듈을 켠 init 의 순서·인자 0개와 3개 함수, 권한 밖 SDK 주소면 [받는 중] 표시가 남던 결함.
//   S20~S21 은 같은 날 새 눈 검토에서 나온 예전 결함: 권한에 없는 SDK 함수(공통 속성 해제·전체삭제, 사용자 속성 삭제, thinkingdata 의 시간측정),
//   SDK 에 없는 함수(unsetSuperProperties, autoTrackSinglePage), 속성 삭제 태그가 유저를 통째로 지우는 SDK userDel 을 가리키던 것(권한이 없어 실제 GTM 에서는 권한 오류로 멈췄다).
//
// - GTM 처럼 템플릿 권한(WEB_PERMISSIONS)을 검사한다: 권한에 없는 전역·스크립트 주소·데이터 영역 키를 쓰면 오류로 기록한다.
// - createQueue('dataLayer') 로 보낸 값은 GTM 데이터 모델처럼 합쳐 두고 copyFromDataLayer 가 그것을 읽는다.
//
//   S29~S32 는 2026-12-28 운영 모듈을 npm 배포본으로 바꿀 때: 진짜 모양의 구성 센터 응답으로 실험 값 · 웹 팝업 · 클라이언트 채널을 끝까지 본다.
//   S32 는 그때 찾은 것: 구성 센터 SDK 1.3.3 부터 로그인 직후의 다시 받기가 'account changed' 로 버려져 실험 값이 앞 유저 것으로 남는다.
//
// - 분석 SDK 와 모듈 SDK(구성 센터 · 실험 · 팝업 Content UI · 운영)는 jsdelivr(npm)에서 실제로 받는다.
// - 수집 서버는 가짜 도메인(receiver.test.invalid)으로 두고 모두 가로챈다 — 실제 수집 서버로 아무것도 나가지 않는다.
// - 한계: GTM 이 샌드박스 함수를 페이지로 넘길 때의 변환은 흉내 내지 못한다(실제 GTM 시험이 따로 필요).
const { chromium } = require('playwright-core');
const fs = require('fs');
const http = require('http');
const zlib = require('zlib');

const SDK_URL_LEGACY = 'https://cdn.jsdelivr.net/npm/thinkingdata-browser'; // v2.3.1 까지의 기본값. 이미 만든 태그에 저장돼 있다
const SDK_URL_PINNED = 'https://cdn.jsdelivr.net/npm/thinkingdata-browser@2.7.2/thinkingdata.umd.min.js';

const MODULE_URLS = {
  remoteConfig: 'https://cdn.jsdelivr.net/npm/thinkingdata-rcc@1.3.5/web/index.umd.js',
  experiment: 'https://cdn.jsdelivr.net/npm/thinkingdata-experiment@1.1.1/web/index.umd.js',
  contentUi: 'https://cdn.jsdelivr.net/npm/thinkingdata-content-ui@1.0.2/td-content-ui.umd.min.js',
  strategy: 'https://cdn.jsdelivr.net/npm/thinkingdata-strategy@1.5.3/web/index.umd.js',
};

const TPL = process.argv[2];
const CHROME = process.argv[3];
const src = fs.readFileSync(TPL, 'utf8');
const sandbox = src.split(/^___SANDBOXED_JS_FOR_WEB_TEMPLATE___\n/m)[1].split(/^___WEB_PERMISSIONS___\n/m)[0];
const section = (name) => src.split(new RegExp('^___' + name + '___\\n', 'm'))[1].split(/\n\n\n___/)[0];

// 템플릿 권한 → { globals: {키: 'rwx'}, inject: [주소 패턴], dataLayer: [키 패턴] }
function readPermissions() {
  const out = { globals: {}, inject: [], dataLayer: [] };
  for (const p of JSON.parse(section('WEB_PERMISSIONS'))) {
    const id = p.instance.key.publicId;
    const param = (k) => (p.instance.param || []).find((x) => x.key === k);
    if (id === 'access_globals') {
      for (const it of param('keys').value.listItem) {
        const v = it.mapValue;
        out.globals[v[0].string] = (v[1].boolean ? 'r' : '') + (v[2].boolean ? 'w' : '') + (v[3].boolean ? 'x' : '');
      }
    } else if (id === 'inject_script') {
      out.inject = param('urls').value.listItem.map((x) => x.string);
    } else if (id === 'read_data_layer') {
      out.dataLayer = param('keyPatterns').value.listItem.map((x) => x.string);
    }
  }
  return out;
}
const PERMS = readPermissions();

const page_html = `<!doctype html><html><head><title>harness</title></head><body><script>
window.__calls = [];
window.__callArgs = [];
window.__permErrors = [];
window.__model = {};
const __PERMS = ${JSON.stringify(PERMS)};
function __deny(what) { window.__permErrors.push(what); console.error('PERMISSION ' + what); throw new Error('permission denied: ' + what); }
function __need(key, mode) { if (!(__PERMS.globals[key] || '').includes(mode)) __deny('access_globals ' + mode + ' ' + key); }
function __urlOk(url) { return __PERMS.inject.some((p) => (p.endsWith('*') ? url.startsWith(p.slice(0, -1)) : url === p)); }
function __dlOk(key) { return __PERMS.dataLayer.some((p) => (p.endsWith('.*') ? key === p.slice(0, -2) || key.startsWith(p.slice(0, -1)) : key === p)); }
function __isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
// GTM 데이터 모델처럼 객체는 재귀로 합치고, 그 밖의 값(null 포함)은 덮어쓴다
function __merge(dst, src) { for (const k of Object.keys(src)) { if (__isObj(src[k]) && __isObj(dst[k])) __merge(dst[k], src[k]); else dst[k] = __isObj(src[k]) ? JSON.parse(JSON.stringify(src[k])) : src[k]; } }
// GTM 과 같게: 클래스로 만든 객체는 템플릿으로 넘어오지 않고 undefined 가 된다(2026-12-28 실제 gtm.js 로 확인). TDExperiment.fetch() 가 그렇다
function __gtmValue(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype ? undefined : v; }
const __storage = {};
const __scriptCache = {};
window.__initConfigs = {};
function __resolve(p) { const parts = p.split('.'); let obj = window; for (const k of parts.slice(0, -1)) { obj = obj == null ? undefined : obj[k]; } return [obj, parts[parts.length - 1]]; }
function __require(name) {
  switch (name) {
    // GTM 과 같게: cacheToken 이 같으면 스크립트를 한 번만 만들고, 뒤 호출은 결과를 기다렸다 같은 콜백을 받는다
    case 'injectScript': return (url, ok, fail, token) => {
      if (!__urlOk(url)) __deny('inject_script ' + url);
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
    case 'callInWindow': return (p, ...args) => { __need(p, 'x'); __calls.push(['call', p]); __callArgs.push([p, args]); if (p === 'TDExperiment.init' || p === 'TDStrategy.init') window.__initConfigs[p] = args[0]; const [obj, k] = __resolve(p); const fn = obj == null ? undefined : obj[k]; if (typeof fn !== 'function') { __calls.push(['call-missing', p]); return undefined; } return __gtmValue(fn.apply(obj, args)); };
    case 'copyFromWindow': return (p) => { __need(p, 'r'); return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), window); };
    case 'setInWindow': return (p, v, override) => { __need(p, 'w'); const [obj, k] = __resolve(p); if (obj == null) return false; if (override || obj[k] === undefined) { obj[k] = v; return true; } return false; };
    case 'logToConsole': return (...a) => console.log(...a);
    case 'callLater': return (fn) => { setTimeout(fn, 0); };
    case 'getTimestampMillis': return () => Date.now();
    case 'makeNumber': return (v) => Number(v);
    case 'templateStorage': return { getItem: (k) => __storage[k], setItem: (k, v) => { __storage[k] = v; }, removeItem: (k) => { delete __storage[k]; } };
    case 'getUrl': return () => location.href;
    case 'readTitle': return () => document.title;
    case 'getReferrerUrl': return () => document.referrer;
    case 'copyFromDataLayer': return (key) => { if (!__dlOk(key)) __deny('read_data_layer ' + key); return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), window.__model); };
    case 'createQueue': return (n) => { __need(n, 'r'); __need(n, 'w'); window[n] = window[n] || []; return (v) => { window[n].push(v); if (n === 'dataLayer' && __isObj(v)) __merge(window.__model, v); }; };
    // GTM 과 같게: 권한이 있는지 묻기만 하고 예외는 던지지 않는다. 템플릿은 SDK 주소 확인에만 쓴다
    case 'queryPermission': return (perm, arg) => { if (perm === 'inject_script') return __urlOk(arg); throw new Error('mock missing queryPermission ' + perm); };
    case 'JSON': return { parse: (t) => JSON.parse(t), stringify: (v) => JSON.stringify(v) };
    default: throw new Error('mock missing: ' + name);
  }
}
window.__SANDBOX = ${JSON.stringify(sandbox)};
window.runTag = (data) => new Promise((resolve) => {
  data.gtmOnSuccess = () => resolve('success');
  data.gtmOnFailure = () => resolve('failure');
  try { new Function('require', 'data', window.__SANDBOX)(__require, data); } catch (e) { resolve('error: ' + e.message); }
});
</script></body></html>`;

const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page_html); });

const INIT = {
  tagType: 'init', appId: 'test_app_id', serverUrl: 'https://receiver.test.invalid/sync_js',
  sdkUrl: SDK_URL_LEGACY, instanceName: 'ta', enableLogging: true,
};

let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!cond) failures++;
}

// 구성 센터 응답 만들기: SDK 는 data 를 base64 → gzip → JSON 순서로 푼다(서명 머리글이 없으면 검사를 건너뛴다)
const packConfig = (config) => zlib.gzipSync(Buffer.from(JSON.stringify({ config, type: {}, templateInfo: { activationStrategy: 'immediately', expirationPeriod: 3600 } }))).toString('base64');
// eventName 이 한 번 오면 트리거되는 클라이언트 트리거 작업(모양은 본사 TDStrategy-JS 저장소의 시험을 따랐다)
function strategyTask(taskId, eventName, channel, content) {
  const day = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10) + ' 00:00:00';
  return {
    taskId, projectId: 1, currentVersion: 1, status: 1, pushMode: 1, pushType: 1, isTargetUser: true, pushId: 'test-push', tzOffset: 0,
    startDate: day(-2), endDate: day(2), triggerType: 3, ...channel,
    triggerRule: JSON.stringify([{ eventTriggerType: 3, eventTriggerCaliberType: 0, periodTimeSymbol: 'TS02', periodStart: day(-2), periodEnd: day(2),
      events: [{ eventName, key: eventName, num: '1', taPropQuota: { analysis: 'A200' }, uceCalcuSymbol: 'C00' }] }]),
    groupContentList: [{ content }],
  };
}
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const popupTask = (eventName) => strategyTask('popup', eventName, { channelType: 3, channelMsgType: 'in_app' }, {
  inAppMessage: JSON.stringify({ template: { id: 'image_text', version: 1 }, layout: 'modal', data: { title: '시험 팝업', body: '본문', image: { url: 'https://receiver.test.invalid/pixel.png' } } }) });
const customTask = (eventName) => strategyTask('custom', eventName, { channelType: 4, channelMsgType: 'client' }, { title: '직접 그리기' });

async function newPage(browser, opts = {}) {
  const ctx = await browser.newContext();
  const receiver = [];
  const bodies = [];
  await ctx.route('**://receiver.test.invalid/**', async (route) => {
    const url = route.request().url();
    receiver.push(url);
    bodies.push(route.request().postData() || '');
    // 실제 서버 모양: 구성 센터 실패는 code -1(SDK 가 실패 콜백을 부르는 범위), 분석 SDK 설정은 data 포함.
    // HTTP 4xx·5xx 를 주면 SDK 는 실패 콜백을 부르지 않는다(요청 함수가 2xx·304 에서만 끝남). README·도움말에도 그렇게 적었다.
    if (url.includes('/pixel.png')) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(PIXEL.split(',')[1], 'base64') });
    if (opts.remoteConfigs && url.includes('/v1/remote-config/get')) {
      const req = JSON.parse(route.request().postData());
      const account = req.request_params['#account_id'] || 'guest';
      // 값을 함수로 주면 요청한 유저마다 다른 응답을 만든다
      const config = typeof opts.remoteConfigs[req.template_code] === 'function' ? opts.remoteConfigs[req.template_code](account) : opts.remoteConfigs[req.template_code] || {};
      if (opts.remoteConfigDelay) await new Promise((r) => setTimeout(r, opts.remoteConfigDelay));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, data: packConfig(config) }) });
    }
    if (url.includes('/v1/remote-config/get') || url.includes('/v1/remote-config/debug')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":-1,"msg":"mock fail"}' });
    if (url.includes('/v1/remote-config/config')) return route.fulfill({ status: 500, body: 'mock' });
    if (url.includes('/config?appid=')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":0,"data":{"disable_event_list":[]}}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":0}' });
  });
  if (opts.blockStrategy) await ctx.route(MODULE_URLS.strategy, (route) => route.abort());
  if (opts.blockContentUi) await ctx.route(MODULE_URLS.contentUi, (route) => route.abort());
  if (opts.blockRemoteConfig) await ctx.route(MODULE_URLS.remoteConfig, (route) => route.abort());
  // 분석 SDK 를 늦게·못 받게 해서 [SDK 를 받는 동안 이벤트 태그가 실행되는] 상황을 만든다
  if (opts.delaySdk) await ctx.route('**/npm/thinkingdata-browser**', async (route) => { await new Promise((r) => setTimeout(r, opts.delaySdk)); route.continue(); });
  if (opts.blockSdk) await ctx.route('**/npm/thinkingdata-browser**', async (route) => { await new Promise((r) => setTimeout(r, 1500)); route.abort(); });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(m.text()));
  page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message));
  await page.goto('http://localhost:18090/');
  return { ctx, page, receiver, bodies, logs };
}

const waitEvent = (page, ev, ms = 15000) => page.waitForFunction((e) => (window.dataLayer || []).some((x) => x && x.event === e), ev, { timeout: ms }).then(() => true, () => false);
const injects = (page) => page.evaluate(() => window.__calls.filter((c) => c[0] === 'inject').map((c) => c[1]));
const events = (page) => page.evaluate(() => (window.dataLayer || []).map((x) => x && x.event));
const permErrors = (page) => page.evaluate(() => window.__permErrors);
const run = (page, d) => page.evaluate((x) => window.runTag(x), d);
// 콜백 안에서 권한 오류가 나면 태그가 끝나지 않는다(GTM 도 같다) — 시간 제한으로 본다
const runWithin = (page, d, ms = 5000) => Promise.race([run(page, d), new Promise((r) => setTimeout(() => r('timeout'), ms))]);
const callCount = (page, path) => page.evaluate((p) => window.__calls.filter((c) => c[0] === 'call' && c[1] === p).length, path);
const lastArgs = (page, path) => page.evaluate((p) => { const a = window.__callArgs.filter((c) => c[0] === p).pop(); return a ? JSON.parse(JSON.stringify(a[1])) : null; }, path);
// 구성 센터 SDK 의 addClientParams 는 값을 작업 대기열에 올려(저장된 값 읽기 → 넣기 → 저장) 잠시 뒤에 반영한다.
// 바로 읽으면 빈 값일 수 있어 조건이 맞을 때까지 최대 5초 다시 읽는다(2026-12-21 GitHub Actions 에서 바로 읽은 값이 가끔 {}).
async function clientParamsWhen(page, ok) {
  const read = () => page.evaluate(() => JSON.stringify(window.TDRemoteConfig && window.TDRemoteConfig.getClientParams ? window.TDRemoteConfig.getClientParams() : null));
  const t0 = Date.now();
  let cur = await read();
  while (!ok(cur) && Date.now() - t0 < 5000) {
    await page.waitForTimeout(100);
    cur = await read();
  }
  return cur;
}
// 수집 서버로 간 요청(주소와 본문)을 풀어 하나의 글로 — SDK 는 이벤트를 주소의 data=(base64)로 보내고, form 본문으로 보낼 때도 있다
const sentText = (items) => items.map((x) => { let out = x; try { const params = x.startsWith('http') ? new URL(x).searchParams : new URLSearchParams(x); for (const [, v] of params) { out += ' ' + v + ' ' + Buffer.from(v, 'base64').toString('utf8'); } } catch (e) { /* 풀 수 없으면 그대로 */ } return out; }).join('\n');
const findParam = (list, name) => { for (const p of list) { if (p.name === name) return p; if (p.subParams) { const f = findParam(p.subParams, name); if (f) return f; } } return null; };

(async () => {
  // S0: 모듈 묶음 표시 조건. GTM 은 숨은 필드 값을 저장하지 않는다 — useSubInstance 값이 없는 옛 태그(하위 인스턴스 옵션 전 템플릿으로 만든 것)에서도
  // 모듈 묶음이 보이려면 [useSubInstance EQUALS false] 가 아니라 [NOT_EQUALS true] 여야 한다(2026-12-19 GTM API 로 두 조건 비교 확인).
  {
    const params = JSON.parse(src.split(/^___TEMPLATE_PARAMETERS___\n/m)[1].split(/\n\n\n___/)[0]);
    const find = (list) => { for (const p of list) { if (p.name === 'modulesGroup') return p; if (p.subParams) { const f = find(p.subParams); if (f) return f; } } return null; };
    const g = find(params);
    const cond = JSON.stringify(g && g.enablingConditions);
    check('S0 모듈 묶음 조건 = useSubInstance NOT_EQUALS true', cond === JSON.stringify([{ paramName: 'useSubInstance', paramValue: true, type: 'NOT_EQUALS' }]), cond);
    // GTM 은 필드를 묶음(GROUP)까지 세어 100개까지만 받는다. 넘으면 [가져오기]·저장이 막힌다(2026-12-19 105개에서 "remove 5 fields")
    const countParams = (list) => list.reduce((n, p) => n + 1 + (p.subParams ? countParams(p.subParams) : 0)
      + (p.radioItems || []).reduce((m, r) => m + (r.subParams ? countParams(r.subParams) : 0), 0), 0);
    const total = countParams(params);
    check('S0 필드 수(묶음 포함) 100개 이하', total <= 100, String(total));
    // 화면 글자는 AE 콘솔 표기를 따른다: 유저 속성, 게스트 ID(#distinct_id). [유저 ID]는 서버가 만드는 #user_id 라
    // SDK 로 넣을 수 없으니 태그 문구에 쓰지 않는다(2026-12-20 새 눈 검토: 게스트 ID 태그가 [비로그인 유저 ID]로 바뀐 것)
    const uiText = [];
    const walk = (list) => list.forEach((p) => {
      ['displayName', 'help', 'newRowButtonText'].forEach((k) => p[k] && uiText.push(p[k]));
      (p.selectItems || []).forEach((s) => uiText.push(s.displayValue));
      (p.valueValidators || []).forEach((v) => v.errorMessage && uiText.push(v.errorMessage));
      if (p.subParams) walk(p.subParams);
    });
    walk(params);
    const bad = uiText.filter((t) => /사용자 속성|유저 ID|사용자 ID/.test(t));
    check('S0 화면 글자에 [사용자 속성]·[유저 ID]·[사용자 ID] 없음', bad.length === 0, bad.join(' / ').slice(0, 200));
    const dg = findParam(params, 'setDistinctIdGroup');
    const dText = [dg.displayName, ...dg.subParams.flatMap((p) => [p.displayName, ...(p.valueValidators || []).map((v) => v.errorMessage)])].join(' | ');
    check('S0 게스트 ID 태그 문구가 모두 [게스트 ID]', dText.split(' | ').every((t) => t.includes('게스트 ID')), dText);
    // 수집 서버 기본값은 수집 서버 하나의 주소다. 다른 서버를 쓰는 프로젝트가 [기본값을 그대로 두라]는 도움말을 따르면
    // 데이터가 엉뚱한 서버로 간다 → 콘솔의 [데이터 수집 주소]를 넣으라고 안내한다(2026-12-20). App ID 도 숫자 프로젝트 ID 와 헷갈리지 않게.
    // 화면 표기: 설정(톱니바퀴) → 프로젝트 관리 → 연동 설정 의 APP_ID · 데이터 수집 주소(2026-11-13 ae-demo 실측, thinkingai 온보딩 가이드)
    const su = findParam(params, 'serverUrl').help;
    check('S0 수집 서버 도움말이 [연동 설정]의 [데이터 수집 주소]를 가리키고 기본값 유지를 권하지 않음',
      su.includes('연동 설정') && su.includes('데이터 수집 주소') && !/변경하지 않는 것을 권장/.test(su), su);
    const ah = findParam(params, 'appId').help;
    check('S0 App ID 도움말이 [연동 설정]의 APP_ID 를 가리킴', ah.includes('연동 설정') && ah.includes('APP_ID'), ah);
  }
  // S27: GTM 커뮤니티 템플릿 갤러리 조건(2026-12-21 developers.google.com/tag-platform/tag-manager/templates/gallery · /style 확인).
  // INFO 의 categories 는 정해진 값 1~3개, 아이콘은 정사각형 48~96px·50KB 미만, metadata.yaml 맨 위 sha 는 게시할 template.tpl 이 든 커밋(브랜치 이름 안 됨).
  {
    const info = JSON.parse(section('INFO'));
    const ALLOWED = ['ADVERTISING', 'AFFILIATE_MARKETING', 'ANALYTICS', 'ATTRIBUTION', 'CHAT', 'CONVERSIONS', 'DATA_WAREHOUSING',
      'EMAIL_MARKETING', 'EXPERIMENTATION', 'HEAT_MAP', 'LEAD_GENERATION', 'MARKETING', 'PERSONALIZATION', 'REMARKETING', 'SALES',
      'SESSION_RECORDING', 'SOCIAL', 'SURVEY', 'TAG_MANAGEMENT', 'UTILITY'];
    const cats = info.categories || [];
    check('S27 갤러리 분류(categories) 1~3개, 정해진 값만', cats.length >= 1 && cats.length <= 3 && cats.every((c) => ALLOWED.includes(c)), JSON.stringify(cats));
    const m = /^data:image\/png;base64,(.+)$/.exec((info.brand && info.brand.thumbnail) || '');
    const png = m ? Buffer.from(m[1], 'base64') : Buffer.alloc(0);
    const isPng = png.length > 24 && png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const w = isPng ? png.readUInt32BE(16) : 0;
    const h = isPng ? png.readUInt32BE(20) : 0;
    check('S27 아이콘이 정사각형 48~96px, 50KB 미만 PNG', w === h && w >= 48 && w <= 96 && png.length < 50 * 1024, `${w}x${h} ${png.length}B`);
    const repo = require('path').dirname(require('path').resolve(TPL));
    const meta = fs.readFileSync(require('path').join(repo, 'metadata.yaml'), 'utf8');
    const sha = (/^\s*-\s*sha:\s*"?([^"\s#]+)"?/m.exec(meta) || [])[1] || '';
    // 그 커밋의 template.tpl 이 지금 시험하는 파일과 같아야 한다(2026-12-21 새 눈 검토: 묵은 커밋 번호도 통과하던 것).
    // 그래서 template.tpl 을 고치면 이 검사는 실패한다 → template.tpl 을 커밋하고 그 번호로 metadata.yaml 을 따로 커밋한 뒤 통과한다.
    const git = (...a) => { try { return require('child_process').execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return ''; } };
    const published = /^[0-9a-f]{40}$/.test(sha) ? git('rev-parse', sha + ':template.tpl') : '';
    const current = git('hash-object', require('path').resolve(TPL));
    check('S27 metadata.yaml 맨 위 sha 의 template.tpl 이 지금 template.tpl 과 같음', published !== '' && published === current, `${sha} ${published.slice(0, 8)} vs ${current.slice(0, 8)}`);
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
      check('S1 불러온 순서 = 분석 → 구성 센터 → 실험 → 팝업(Content UI) → 운영', JSON.stringify(inj) === JSON.stringify([
        SDK_URL_PINNED, MODULE_URLS.remoteConfig, MODULE_URLS.experiment, MODULE_URLS.contentUi, MODULE_URLS.strategy]), JSON.stringify(inj));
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
      check('S1 권한 위반 없음', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));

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
      check('S7 실험만: 운영 · 팝업 SDK 안 불러옴', r === 'success' && JSON.stringify(inj) === JSON.stringify([SDK_URL_PINNED, MODULE_URLS.remoteConfig, MODULE_URLS.experiment]), JSON.stringify(inj));
      await ctx.close();
    }
    // S8: 운영만 + 테스트 발송 → TDStrategy 만, debug 주소로 요청
    {
      const { ctx, page, receiver } = await newPage(browser);
      const r = await page.evaluate((d) => window.runTag(d), { ...INIT, enableStrategy: true, strategyDebugMode: true });
      const inj = await injects(page);
      await page.waitForTimeout(3000);
      const rc = receiver.filter((u) => u.includes('/v1/remote-config/'));
      check('S8 운영만: 실험 SDK 안 불러옴', r === 'success' && JSON.stringify(inj) === JSON.stringify([SDK_URL_PINNED, MODULE_URLS.remoteConfig, MODULE_URLS.contentUi, MODULE_URLS.strategy]), JSON.stringify(inj));
      check('S8 테스트 발송: 구성 센터 debug 주소 사용', rc.some((u) => u.includes('/v1/remote-config/debug')), rc.join(' '));
      await ctx.close();
    }
    // S9: 모듈 끈 init 뒤 같은 이름 init 으로 실험 켜기 → 실험이 붙는다(검토 결함 3a)
    {
      const { ctx, page } = await newPage(browser);
      const r1 = await page.evaluate((d) => window.runTag(d), { ...INIT });
      const r2 = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true });
      const inj = await injects(page);
      check('S9 두 번째 init 으로 실험 켜기 → 실험 SDK 붙음', r1 === 'success' && r2 === 'success' && inj.includes(MODULE_URLS.experiment) && (await page.evaluate(() => window.te_experiment_module)) === true, `${r1} ${r2} ${JSON.stringify(inj)}`);
      await ctx.close();
    }
    // S10: 실험만 켠 init 뒤 다른 init 으로 운영 켜기 → 운영이 붙고, 구성 센터·실험은 다시 안 불러온다(검토 결함 3b)
    {
      const { ctx, page } = await newPage(browser);
      const r1 = await page.evaluate((d) => window.runTag(d), { ...INIT, enableExperiment: true });
      const r2 = await page.evaluate((d) => window.runTag(d), { ...INIT, enableStrategy: true });
      const inj = await injects(page);
      const calls = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'call' && c[1].endsWith('.init') && c[1] !== 'thinkingdata.init').map((c) => c[1]));
      check('S10 뒤 init 의 운영 붙음, 구성 센터 한 번만, 실험 init 한 번만', r1 === 'success' && r2 === 'success' && inj.filter((u) => u === MODULE_URLS.strategy).length === 1 && inj.filter((u) => u === MODULE_URLS.remoteConfig).length === 1 && JSON.stringify(calls) === '["TDExperiment.init","TDStrategy.init"]', `${r1} ${r2} ${JSON.stringify(inj)} ${JSON.stringify(calls)}`);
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

    // S29: 실제 모양의 응답으로 끝까지 — 실험 값, 웹 앱 내 메시지(SDK 가 팝업을 그림), 클라이언트 채널(dataLayer).
    // TDStrategy 1.5.0 부터 앱 내 메시지는 triggerListener 로 오지 않고 Content UI 가 그린다.
    {
      const feature = { btn: 'red', experiment_detail: [{ '#experiment_id': 'e1', '#experiment_group_id': 'g1', '#is_control_group': false, '#feature_list': ['btn'] }] };
      const remoteConfigs = { ta_feature: { ta_feature: feature }, td_strategy: { td_strategy_info: [popupTask('buy'), customTask('buy')] } };
      const { ctx, page, receiver, bodies, logs } = await newPage(browser, { remoteConfigs });
      const r = await run(page, { ...INIT, enableExperiment: true, enableStrategy: true });
      check('S29 실험 값 받음 → te_experiment_ready', r === 'success' && await waitEvent(page, 'te_experiment_ready'), r);
      await run(page, { tagType: 'experimentValue', experimentKeys: [{ featureKey: 'btn', valueType: 'string' }] });
      const btn = await page.evaluate(() => window.dataLayer.filter((x) => x.te_experiment).pop().te_experiment.btn);
      await page.waitForTimeout(1500); // 운영 SDK 가 작업을 저장할 시간
      const exposed = /"te_experiment_exposure"/.test(sentText([...receiver, ...bodies])) && /"#experiment_group_id":"g1"/.test(sentText([...receiver, ...bodies]));
      check('S29 실험 값 읽기 → 값과 노출 이벤트(te_experiment_exposure)', btn === 'red' && exposed, `${btn} ${exposed}`);
      await run(page, { tagType: 'track', instanceNameOther: 'ta', trackEventName: 'buy', enableLogging: true });
      const popup = await page.getByText('시험 팝업').first().waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false);
      check('S29 앱 내 메시지 → 팝업이 화면에 보임', popup, logs.filter((l) => /In-app message/.test(l)).join(' | ').slice(0, 200));
      check('S29 클라이언트 채널 → te_strategy_trigger', await waitEvent(page, 'te_strategy_trigger', 5000));
      await page.waitForTimeout(1500);
      const ids = await page.evaluate(() => window.dataLayer.filter((x) => x.event === 'te_strategy_trigger').map((x) => x.te_strategy.taskId));
      check('S29 dataLayer 로는 클라이언트 채널 작업만 옴', JSON.stringify(ids) === '["custom"]', JSON.stringify(ids));
      const sent = sentText([...receiver, ...bodies]);
      const status = (task) => [...sent.matchAll(new RegExp(`"#ops_task_id":"${task}"[^}]*?"#ops_push_status":(\\d+)`, 'g'))].map((m) => m[1]);
      check('S29 팝업 기록 = 발송 성공(6)과 노출(14)', ['6', '14'].every((x) => status('popup').includes(x)), JSON.stringify(status('popup')));
      check('S29 페이지 오류 · 권한 위반 없음', !logs.some((l) => l.startsWith('PAGEERROR')) && (await permErrors(page)).length === 0, logs.filter((l) => l.startsWith('PAGEERROR')).join(' | '));
      await ctx.close();
    }
    // S30: 팝업 SDK(Content UI)만 못 받으면 te_module_error 로 알리고, 클라이언트 채널 작업은 그대로 받는다
    {
      const { ctx, page } = await newPage(browser, { blockContentUi: true, remoteConfigs: { td_strategy: { td_strategy_info: [customTask('buy')] } } });
      const r = await run(page, { ...INIT, enableStrategy: true });
      const errs = await page.evaluate(() => window.dataLayer.filter((x) => x.event === 'te_module_error').map((x) => x.te_module_error.module));
      check('S30 팝업 SDK 실패 → te_module_error(TDContentUI), init 성공', r === 'success' && JSON.stringify(errs) === '["TDContentUI"]', `${r} ${JSON.stringify(errs)}`);
      await page.waitForTimeout(1500);
      await run(page, { tagType: 'track', instanceNameOther: 'ta', trackEventName: 'buy', enableLogging: true });
      check('S30 그래도 클라이언트 채널 작업은 te_strategy_trigger 로 옴', await waitEvent(page, 'te_strategy_trigger', 8000));
      await ctx.close();
    }
    // S31: 도움말이 파일을 받는 곳을 맞게 알려 준다. 권한은 쓰는 주소만 연다(분석 SDK 를 급히 옮길 때 쓰는 회사 서버 경로는 유지)
    {
      const help = (n) => findParam(JSON.parse(section('TEMPLATE_PARAMETERS')), n).help;
      check('S31 운영 도움말: jsdelivr 에서 받고 앱 내 메시지는 SDK 가 띄운다고 안내', help('enableStrategy').includes('cdn.jsdelivr.net') && help('enableStrategy').includes('앱 내 메시지') && !help('enableStrategy').includes('sdk.apps.thinkingai.io'), help('enableStrategy').slice(0, 160));
      check('S31 실험 도움말: jsdelivr 에서 받는다고 안내', help('enableExperiment').includes('cdn.jsdelivr.net') && !help('enableExperiment').includes('sdk.apps.thinkingai.io'));
      check('S31 스크립트 권한 = 쓰는 주소만', JSON.stringify([...PERMS.inject].sort()) === JSON.stringify([SDK_URL_PINNED, ...Object.values(MODULE_URLS), 'https://sdk.apps.thinkingai.io/web/*'].sort()), JSON.stringify(PERMS.inject));
    }

    // S32: 로그인하면 실험 값이 새 유저 값으로 바뀐다. 로그인 태그는 기다리지 않고 바로 끝난다
    {
      const { ctx, page } = await newPage(browser, { remoteConfigs: { ta_feature: (account) => ({ ta_feature: { btn: 'for_' + account } }) } });
      const value = async () => { await run(page, { tagType: 'experimentValue', experimentKeys: [{ featureKey: 'btn', valueType: 'string' }] }); return page.evaluate(() => window.dataLayer[window.dataLayer.length - 1].te_experiment.btn); };
      await run(page, { ...INIT, enableExperiment: true });
      await waitEvent(page, 'te_experiment_ready');
      const before = await value();
      const t0 = Date.now();
      const r = await run(page, { tagType: 'login', instanceNameOther: 'ta', accountId: 'u1' });
      const took = Date.now() - t0;
      let after = await value();
      while (after === before && Date.now() - t0 < 4000) { await page.waitForTimeout(100); after = await value(); }
      check('S32 로그인 → 실험 값이 새 유저 값으로 바뀜', r === 'success' && before === 'for_guest' && after === 'for_u1', `${r} ${before} → ${after}`);
      check('S32 로그인 태그는 바로 끝남', took < 300, took + 'ms');
      await ctx.close();
      // 첫 값을 받는 도중에 로그인하면 SDK 가 그 요청을 버린다 → te_experiment_error 로 알리고, 새 유저 값은 이벤트 없이 뒤에 들어온다(README 에 적음)
      const p2 = await newPage(browser, { remoteConfigDelay: 1000, remoteConfigs: { ta_feature: (account) => ({ ta_feature: { btn: 'for_' + account } }) } });
      await run(p2.page, { ...INIT, enableExperiment: true });
      await p2.page.waitForTimeout(300);
      await run(p2.page, { tagType: 'login', instanceNameOther: 'ta', accountId: 'u1' });
      const failed = await waitEvent(p2.page, 'te_experiment_error', 3000);
      const why = await p2.page.evaluate(() => (window.dataLayer.find((x) => x.event === 'te_experiment_error') || {}).te_experiment_error);
      check('S32 첫 값 받는 중 로그인 → te_experiment_error(account changed)', failed && why.message === 'account changed', JSON.stringify(why));
      await p2.page.waitForTimeout(2500);
      const late = await p2.page.evaluate(() => window.TDExperiment.getValueAsString('btn'));
      check('S32 그 뒤 새 유저 값이 들어옴', late === 'for_u1' && !(await events(p2.page)).includes('te_experiment_ready'), late);
      await p2.ctx.close();
    }

    // S13: 새 태그 타입이 설정 화면에 있다
    {
      const params = JSON.parse(section('TEMPLATE_PARAMETERS'));
      const items = params[0].selectItems.map((x) => x.value);
      // 필드 수 상한(100) 때문에 도달 이벤트는 [기본 이벤트 전송] 묶음을 같이 쓰고, 클라이언트 파라미터는 묶음 없는 표 하나다
      const tg = findParam(params, 'trackGroup'); const cp = findParam(params, 'clientParams');
      check('S13 태그 타입에 운영 도달 이벤트·클라이언트 파라미터', items.includes('strategyReceipt') && items.includes('strategyClientParams'), JSON.stringify(items.slice(-4)));
      check('S13 표시 조건: 기본 이벤트 묶음 = track 또는 strategyReceipt, 표 = strategyClientParams', !!tg && !!cp && JSON.stringify(tg.enablingConditions.map((c) => c.paramValue)) === '["track","strategyReceipt"]' && JSON.stringify(cp.enablingConditions) === JSON.stringify([{ paramName: 'tagType', paramValue: 'strategyClientParams', type: 'EQUALS' }]), JSON.stringify([tg && tg.enablingConditions, cp && cp.enablingConditions]));
    }
    // S14: 운영 도달 이벤트 — 마지막 운영 결과의 #ops_receipt_properties 를 붙여 보낸다(채널 [도달 퍼널 설정]이 이 속성으로 센다)
    {
      const { ctx, page } = await newPage(browser);
      await run(page, { ...INIT, enableStrategy: true });
      const r0 = await run(page, { tagType: 'strategyReceipt', trackEventName: 'ops_show', instanceNameOther: 'ta', enableLogging: true });
      check('S14 운영 결과 전에 실행 → 실패', r0 === 'failure', r0);
      await page.evaluate(() => window.__initConfigs['TDStrategy.init'].triggerListener({ taskId: 't1', content: { offer: 'a' }, opsProperties: { '#ops_receipt_properties': { ops_project_id: 1, ops_task_id: 't1' } } }));
      const r1 = await run(page, { tagType: 'strategyReceipt', trackEventName: 'ops_show', trackEventProperties: [{ name: 'slot', value: 'home' }], instanceNameOther: 'ta', enableLogging: true });
      const a1 = await lastArgs(page, 'ta.track');
      check('S14 도달 이벤트에 #ops_receipt_properties + 함께 보낼 속성', r1 === 'success' && JSON.stringify(a1) === JSON.stringify(['ops_show', { slot: 'home', '#ops_receipt_properties': { ops_project_id: 1, ops_task_id: 't1' } }]), r1 + ' ' + JSON.stringify(a1));
      await page.evaluate(() => window.__initConfigs['TDStrategy.init'].triggerListener({ taskId: 't2', content: {}, opsProperties: { '#ops_receipt_properties': { ops_task_id: 't2' } } }));
      await run(page, { tagType: 'strategyReceipt', trackEventName: 'ops_click', instanceNameOther: 'ta' });
      const a2 = await lastArgs(page, 'ta.track');
      check('S14 다음 운영 결과로 바뀌면 그 값(앞 작업 값이 섞이지 않음)', JSON.stringify(a2) === JSON.stringify(['ops_click', { '#ops_receipt_properties': { ops_task_id: 't2' } }]), JSON.stringify(a2));
      check('S14 권한 위반 없음', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));
      await ctx.close();
    }
    // S15: 운영 클라이언트 파라미터 — 모듈이 붙기 전이면 모아 두었다가 붙을 때 넣는다
    {
      const { ctx, page } = await newPage(browser);
      const r0 = await run(page, { tagType: 'strategyClientParams', clientParams: [{ name: 'vip_level', value: '3' }], instanceNameOther: 'ta', enableLogging: true });
      check('S15 모듈 전 실행 → 성공(모아 둠), 아직 호출 안 함', r0 === 'success' && (await callCount(page, 'TDStrategy.addClientParams')) === 0, r0);
      await run(page, { ...INIT, enableStrategy: true });
      const a0 = await lastArgs(page, 'TDStrategy.addClientParams');
      // 모듈 파일을 실제 서버에서 받는다 — 못 받았으면 te_module_error 가 있으니 결과에 함께 적는다
      const modErr = await page.evaluate(() => JSON.stringify(window.dataLayer.filter((x) => x.event === 'te_module_error')));
      check('S15 운영 모듈이 붙으면 모아 둔 값을 넣음(숫자로 변환)', JSON.stringify(a0) === JSON.stringify([{ vip_level: 3 }]), JSON.stringify(a0) + ' ' + modErr);
      const cp0 = await clientParamsWhen(page, (c) => c.includes('"vip_level":3'));
      check('S15 모아 둔 값이 구성 센터 SDK 에 실제로 들어감', cp0.includes('"vip_level":3'), cp0);
      const r1 = await run(page, { tagType: 'strategyClientParams', clientParams: [{ name: 'channel', value: 'web' }, { name: 'vip_level', value: '' }, { name: 'old_key', value: undefined }], instanceNameOther: 'ta' });
      const a1 = await lastArgs(page, 'TDStrategy.addClientParams');
      const rm = await page.evaluate(() => window.__callArgs.filter((c) => c[0] === 'TDStrategy.removeClientParam').map((c) => c[1][0]));
      check('S15 모듈 뒤: 바로 넣고, 값 칸이 빈 행은 지우고, 값이 없는 변수(undefined) 행은 건너뜀', r1 === 'success' && JSON.stringify(a1) === JSON.stringify([{ channel: 'web' }]) && JSON.stringify(rm) === '["vip_level"]', `${r1} ${JSON.stringify(a1)} ${JSON.stringify(rm)}`);
      const cp = await clientParamsWhen(page, (c) => c.includes('"channel":"web"') && !c.includes('vip_level'));
      check('S15 구성 센터 SDK 에 실제로 들어감', cp.includes('"channel":"web"') && !cp.includes('vip_level'), cp);
      const r2 = await run(page, { tagType: 'strategyClientParams', instanceNameOther: 'ta' });
      check('S15 행이 없으면 실패', r2 === 'failure', r2);
      const r3 = await run(page, { tagType: 'strategyClientParams', clientParams: [{ name: '', value: '3' }], instanceNameOther: 'ta' });
      check('S15 이름이 빈 행만 있으면 실패(빈 이름을 넣지 않음)', r3 === 'failure', r3);
      // 변수가 아직 안 채워진 때 실행돼도 앞 페이지에서 넣어 둔 값을 지우지 않는다
      await run(page, { tagType: 'strategyClientParams', clientParams: [{ name: 'keep_me', value: 'a' }], instanceNameOther: 'ta' });
      const r4 = await run(page, { tagType: 'strategyClientParams', clientParams: [{ name: 'keep_me', value: undefined }, { name: 'keep_me2', value: null }], instanceNameOther: 'ta' });
      // 기다리는 동안 지우기 호출이 늦게 반영될 수 있으니, 지우기를 부르지 않았는지도 함께 본다
      const cp4 = await clientParamsWhen(page, (c) => c.includes('"keep_me":"a"'));
      const rm4 = await page.evaluate(() => window.__callArgs.filter((c) => c[0] === 'TDStrategy.removeClientParam' && /^keep_me/.test(c[1][0])).length);
      check('S15 값이 없는 변수뿐이면 실패하고 저장된 값은 그대로', r4 === 'failure' && cp4.includes('"keep_me":"a"') && rm4 === 0, `${r4} ${cp4} remove=${rm4}`);
      // 같은 이름이 두 줄이면 뒤 줄이 이긴다
      await page.evaluate(() => { window.__callArgs = []; });
      await run(page, { tagType: 'strategyClientParams', clientParams: [{ name: 'dup', value: '' }, { name: 'dup', value: '1' }], instanceNameOther: 'ta' });
      await run(page, { tagType: 'strategyClientParams', clientParams: [{ name: 'dup2', value: '1' }, { name: 'dup2', value: '' }], instanceNameOther: 'ta' });
      const dupCalls = await page.evaluate(() => window.__callArgs.filter((c) => /^TDStrategy\.(add|remove)ClientParam/.test(c[0])).map((c) => c[0].replace('TDStrategy.', '') + ':' + JSON.stringify(c[1][0])));
      check('S15 같은 이름이 두 줄이면 뒤 줄대로(앞: 지움 뒤: 1 → 넣음, 앞: 1 뒤: 지움 → 지움)', JSON.stringify(dupCalls) === JSON.stringify(['addClientParams:{"dup":1}', 'removeClientParam:"dup2"']), JSON.stringify(dupCalls));
      const nameCol = findParam(JSON.parse(section('TEMPLATE_PARAMETERS')), 'clientParams').simpleTableColumns.find((c) => c.name === 'name');
      check('S15 표의 이름 열은 겹치지 않게(isUnique)', nameCol && nameCol.isUnique === true, JSON.stringify(nameCol));
      check('S15 권한 위반 없음', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));
      await ctx.close();
    }
    // S16: 로그인·로그아웃·게스트 ID 로 신원이 바뀌면 실험 값을 다시 받는다(SDK 는 구성 센터만 다시 받고 실험 값은 다시 읽지 않는다 — 2026-12-19 데모 서버로 확인)
    {
      const { ctx, page } = await newPage(browser);
      await run(page, { ...INIT, enableExperiment: true });
      const id = { instanceNameOther: 'ta', enableLogging: true };
      await run(page, { tagType: 'login', accountId: 'u1', ...id });
      await page.waitForTimeout(800);
      const n1 = await callCount(page, 'TDExperiment.fetch');
      await run(page, { tagType: 'login', accountId: 'u1', ...id });
      await page.waitForTimeout(800);
      const n2 = await callCount(page, 'TDExperiment.fetch');
      await run(page, { tagType: 'logout', ...id });
      await page.waitForTimeout(800);
      const n3 = await callCount(page, 'TDExperiment.fetch');
      await run(page, { tagType: 'setDistinctId', distinctId: 'guest_1', ...id });
      await page.waitForTimeout(800);
      const n4 = await callCount(page, 'TDExperiment.fetch');
      check('S16 로그인(바뀜) 1 → 같은 계정 다시 0 → 로그아웃 1 → 게스트 ID 1', `${n1},${n2},${n3},${n4}` === '1,1,2,3', `${n1},${n2},${n3},${n4}`);
      check('S16 권한 위반 없음', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));
      await ctx.close();
      const p2 = await newPage(browser);
      await run(p2.page, { ...INIT });
      const r = await run(p2.page, { tagType: 'login', accountId: 'u1', ...id });
      await p2.page.waitForTimeout(800);
      check('S16 실험 모듈이 없으면 다시 받지 않음(예전과 같음)', r === 'success' && (await callCount(p2.page, 'TDExperiment.fetch')) === 0 && (await permErrors(p2.page)).length === 0, r);
      await p2.ctx.close();
    }
    // S17: 운영·실험 태그는 기본 인스턴스에만 — 하위 인스턴스로 보내기를 켜면 실패
    {
      const { ctx, page } = await newPage(browser);
      await run(page, { ...INIT, enableExperiment: true, enableStrategy: true });
      const sub = { sendToSubInstance: true, instanceNameOther: 'ta' };
      const rs = [
        await run(page, { tagType: 'experimentValue', experimentKeys: [{ featureKey: 'btn', valueType: 'string' }], ...sub }),
        await run(page, { tagType: 'experimentExposure', exposureFeatureKey: 'btn', ...sub }),
        await run(page, { tagType: 'strategyReceipt', trackEventName: 'ops_show', ...sub }),
        await run(page, { tagType: 'strategyClientParams', clientParams: [{ name: 'a', value: '1' }], ...sub })];
      check('S17 하위 인스턴스로 보내기 + 모듈 태그 4종 → 모두 실패', rs.every((x) => x === 'failure'), JSON.stringify(rs));
      await ctx.close();
    }
    // S18: 권한 흉내가 실제로 막는지 — 권한에 없는 인스턴스 이름(te)은 GTM 처럼 막힌다
    {
      const { ctx, page } = await newPage(browser);
      const r = await runWithin(page, { ...INIT, instanceName: 'te' });
      const pe = await permErrors(page);
      check('S18 인스턴스 이름 te → 권한 오류(ta·thinkingdata 만 열려 있음)', r !== 'success' && pe.some((x) => x.endsWith(' te')), `${r} ${JSON.stringify(pe)}`);
      await ctx.close();
      const p2 = await newPage(browser);
      const r2 = await runWithin(p2.page, { ...INIT, instanceName: 'thinkingdata' });
      const pe2 = await permErrors(p2.page);
      check('S18 초기화 태그 이름 thinkingdata → 권한 오류(쓰기는 ta 만)', r2 !== 'success' && pe2.includes('access_globals w thinkingdata'), `${r2} ${JSON.stringify(pe2)}`);
      await p2.ctx.close();
    }
    // S19: 실험 도움말에 로그인 뒤 다시 받기, 운영 도움말에 두 새 태그 안내가 있다
    {
      const params = JSON.parse(section('TEMPLATE_PARAMETERS'));
      const exp = findParam(params, 'enableExperiment').help; const st = findParam(params, 'enableStrategy').help;
      check('S19 도움말 안내', exp.includes('다시 받') && st.includes('운영 도달 이벤트') && st.includes('운영 클라이언트 파라미터'), '');
    }

    // S22: SDK 를 받는 동안 실행된 이벤트 태그는 실패하지 않고 모아 뒀다가, SDK 를 init 한 뒤 실행 순서대로 보낸다
    //      (구매 완료처럼 페이지를 열자마자 실행되는 태그가 SDK 를 받기 전이라 실패해 이벤트가 빠지던 것)
    {
      const { ctx, page, receiver, bodies } = await newPage(browser, { delaySdk: 1500 });
      const id = { instanceNameOther: 'ta', enableLogging: true };
      const initP = run(page, { ...INIT });
      await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'inject'));
      const rs = [];
      rs.push(await runWithin(page, { tagType: 'login', accountId: 'queued_user', ...id }));
      rs.push(await runWithin(page, { tagType: 'setSuperProperties', superProperties: [{ name: 'sp_q', value: '1' }], ...id }));
      rs.push(await runWithin(page, { tagType: 'track', trackEventName: 'queued_purchase', trackEventProperties: [{ name: 'price', value: '1200' }], ...id }));
      rs.push(await runWithin(page, { tagType: 'userDel', deleteProperties: 'q_a, q_b', ...id }));
      const early = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'call' && /^(ta|thinkingdata)\./.test(c[1])).map((c) => c[1]));
      check('S22 SDK 받는 중 이벤트 태그 4개 → 성공(모아 둠), 아직 SDK 호출 없음', rs.every((r) => r === 'success') && early.length === 0, `${JSON.stringify(rs)} ${JSON.stringify(early)}`);
      const ri = await initP;
      const seq = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'call' && /^(ta|thinkingdata)\./.test(c[1])).map((c) => c[1]));
      check('S22 init 뒤 모아 둔 호출을 실행 순서대로', ri === 'success' && JSON.stringify(seq) === JSON.stringify(['thinkingdata.init', 'ta.login', 'ta.setSuperProperties', 'ta.track', 'ta.userUnset', 'ta.userUnset']), `${ri} ${JSON.stringify(seq)}`);
      check('S22 값 그대로(숫자 변환 포함)', JSON.stringify(await lastArgs(page, 'ta.track')) === JSON.stringify(['queued_purchase', { price: 1200 }]) && JSON.stringify(await lastArgs(page, 'ta.login')) === '["queued_user"]', JSON.stringify(await lastArgs(page, 'ta.track')));
      const st = await page.evaluate(() => ({ acc: window.ta.getAccountId(), sp: window.ta.getSuperProperties().sp_q, loading: window.te_sdk_loading, q: (window.te_gtm_queue || []).length }));
      check('S22 SDK 에 실제로 들어감(계정 ID · 공통 속성), 대기열 비고 받는 중 표시 꺼짐', st.acc === 'queued_user' && st.sp === 1 && st.loading === false && st.q === 0, JSON.stringify(st));
      await page.waitForTimeout(1500);
      check('S22 모아 둔 이벤트가 수집 서버로 감', sentText(receiver.concat(bodies)).includes('"#event_name":"queued_purchase"'), String(receiver.length));
      const n = await callCount(page, 'ta.track');
      const r2 = await runWithin(page, { tagType: 'track', trackEventName: 'after_init', ...id });
      check('S22 init 뒤 태그는 바로 보냄(모으지 않음)', r2 === 'success' && (await callCount(page, 'ta.track')) === n + 1 && (await page.evaluate(() => (window.te_gtm_queue || []).length)) === 0, r2);
      check('S22 권한 위반 없음', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));
      await ctx.close();
    }
    // S23: SDK 를 못 받으면 모아 둔 호출은 버리고, 그 뒤 이벤트 태그는 예전처럼 실패한다
    {
      const { ctx, page } = await newPage(browser, { blockSdk: true });
      const id = { instanceNameOther: 'ta', enableLogging: true };
      const initP = run(page, { ...INIT });
      await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'inject'));
      const r0 = await runWithin(page, { tagType: 'track', trackEventName: 'lost_event', ...id });
      const ri = await initP;
      const st = await page.evaluate(() => ({ loading: window.te_sdk_loading, q: (window.te_gtm_queue || []).length }));
      const r1 = await runWithin(page, { tagType: 'track', trackEventName: 'after_fail', ...id });
      check('S23 SDK 실패 → init 실패, 대기열 비우고 받는 중 표시 꺼짐, 뒤 태그는 실패', r0 === 'success' && ri === 'failure' && st.loading === false && st.q === 0 && r1 === 'failure', `${r0} ${ri} ${JSON.stringify(st)} ${r1}`);
      check('S23 권한 위반 없음', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));
      await ctx.close();
    }
    // S24: 초기화 태그가 시작도 안 했으면 모으지 않고 예전처럼 실패한다(설정 실수를 숨기지 않는다)
    {
      const { ctx, page } = await newPage(browser);
      const r = await runWithin(page, { tagType: 'track', trackEventName: 'no_init', instanceNameOther: 'ta', enableLogging: true });
      check('S24 초기화 태그 없이 이벤트 태그 → 실패, 대기열 없음', r === 'failure' && (await page.evaluate(() => window.te_gtm_queue === undefined)), r);
      await ctx.close();
    }
    // S25: 모듈을 켠 init — 모아 둔 로그인은 모듈 파일을 받기 전에 들어간다(실험 모듈이 로그인한 유저로 값을 받게).
    //      인자 0개(logout)·3개(trackLink) 함수도 모았다가 같은 인자로 부른다
    {
      const { ctx, page } = await newPage(browser, { delaySdk: 1500 });
      const id = { instanceNameOther: 'ta', enableLogging: true };
      const initP = run(page, { ...INIT, enableExperiment: true });
      await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'inject'));
      const rs = [];
      rs.push(await runWithin(page, { tagType: 'logout', ...id }));
      rs.push(await runWithin(page, { tagType: 'login', accountId: 'exp_user', ...id }));
      rs.push(await runWithin(page, { tagType: 'trackLink', trackLinkEventName: 'cta_click', trackLinkRules: [{ selectorType: 'id', selectorValue: 'cta' }], ...id }));
      const ri = await initP;
      const order = await page.evaluate(() => window.__calls
        .filter((c) => (c[0] === 'call' && /^ta\.(logout|login|trackLink)$/.test(c[1])) || (c[0] === 'inject' && c[1].includes('/thinkingdata-rcc@')))
        .map((c) => (c[0] === 'inject' ? 'inject:remoteconfig' : c[1])));
      check('S25 모듈 켠 init: 모아 둔 logout·login·trackLink 를 모듈 파일 받기 전에 순서대로', rs.every((r) => r === 'success') && ri === 'success' && JSON.stringify(order) === '["ta.logout","ta.login","ta.trackLink","inject:remoteconfig"]', `${JSON.stringify(rs)} ${ri} ${JSON.stringify(order)}`);
      check('S25 인자 0개·3개 그대로', JSON.stringify(await lastArgs(page, 'ta.logout')) === '[]' && JSON.stringify(await lastArgs(page, 'ta.trackLink')) === JSON.stringify([{ id: ['cta'] }, 'cta_click', {}]), JSON.stringify(await lastArgs(page, 'ta.trackLink')));
      check('S25 권한 위반 없음', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));
      await ctx.close();
    }
    // S26: SDK 주소가 템플릿 권한 밖이면 받기를 시작하지 않고 실패한다
    //      (새 눈 검토 결함: injectScript 가 권한 오류로 멈춰 [받는 중] 표시가 켜진 채 남고, 뒤 이벤트 태그가 성공으로 끝나며 모이기만 했다)
    {
      const { ctx, page } = await newPage(browser);
      const r0 = await runWithin(page, { ...INIT, sdkUrl: 'https://cdn.jsdelivr.net/npm/thinkingdata-browser@2.7.1' });
      const loading = await page.evaluate(() => window.te_sdk_loading);
      const r1 = await runWithin(page, { tagType: 'track', trackEventName: 'after_bad_url', instanceNameOther: 'ta', enableLogging: true });
      check('S26 권한 밖 SDK 주소 → init 실패, 받는 중 표시 안 켜짐, 뒤 이벤트 태그는 실패', r0 === 'failure' && loading !== true && r1 === 'failure', `${r0} ${loading} ${r1}`);
      check('S26 권한 오류 전에 미리 거름(queryPermission)', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));
      await ctx.close();
    }
    // S28: 분석 SDK 는 고정 주소로 받는다. 옛 기본 주소가 저장된 태그·빈 칸·새 기본값 모두 같고, SDK 가 실제로 초기화된다
    //      (2026-12-25 장애: 버전 없는 주소가 CommonJS 파일을 내줘 window.thinkingdata 가 없는데 태그는 성공으로 끝났다)
    for (const [label, sdkUrl] of [['옛 기본 주소가 저장된 태그', SDK_URL_LEGACY], ['빈 칸', ''], ['새 기본값', SDK_URL_PINNED]]) {
      const { ctx, page, logs } = await newPage(browser);
      const r = await run(page, { ...INIT, sdkUrl });
      const appId = await page.evaluate(() => window.thinkingdata && window.thinkingdata.config && window.thinkingdata.config.appId);
      const inj = await injects(page);
      check(`S28 ${label} → 고정 주소로 받고 초기화됨`, r === 'success' && inj.length === 1 && inj[0] === SDK_URL_PINNED && appId === INIT.appId && !logs.some((l) => l.startsWith('PAGEERROR')), `${r} ${JSON.stringify(inj)} ${appId}`);
      await ctx.close();
    }
    // S20: 템플릿이 부르는 SDK 함수는 세 경로(ta · thinkingdata · 하위 인스턴스) 모두 실행 권한이 있고, 실제 SDK 에 있다
    {
      const methods = [...new Set([...sandbox.matchAll(/callTE(?:[0-3]|Each)\('([A-Za-z]+)'/g)].map((m) => m[1]))].sort();
      const noPerm = [];
      for (const prefix of ['ta', 'thinkingdata', 'thinkingdata.gtmSub']) for (const m of methods) if (!(PERMS.globals[prefix + '.' + m] || '').includes('x')) noPerm.push(prefix + '.' + m);
      check('S20 SDK 함수 실행 권한 빠짐 없음', noPerm.length === 0, noPerm.join(' '));
      // 권한 키가 두 번 들어가면 GTM 가져오기·갤러리 검사가 거부할 수 있다(readPermissions 는 객체라 겹친 것이 저절로 합쳐진다)
      const rawKeys = JSON.parse(section('WEB_PERMISSIONS')).filter((x) => x.instance.key.publicId === 'access_globals')
        .flatMap((x) => x.instance.param.find((q) => q.key === 'keys').value.listItem.map((it) => it.mapValue[0].string));
      const dup = rawKeys.filter((k, i) => rawKeys.indexOf(k) !== i);
      check('S20 권한 키가 겹치지 않음', dup.length === 0, dup.join(' '));
      const { ctx, page } = await newPage(browser);
      await run(page, { ...INIT });
      const missing = await page.evaluate((ms) => ms.filter((m) => typeof window.thinkingdata[m] !== 'function'), methods);
      check('S20 부르는 함수가 실제 분석 SDK 에 있음', missing.length === 0, missing.join(' '));
      await ctx.close();
    }
    // S21: 속성 삭제 · 공통 속성 해제 · 전체삭제 · 시간측정 태그가 권한 검사 아래에서 끝나고, 유저 삭제(userDel)를 부르지 않는다
    {
      const { ctx, page } = await newPage(browser);
      await run(page, { ...INIT });
      const id = { instanceNameOther: 'ta', enableLogging: true };
      const r1 = await runWithin(page, { tagType: 'userDel', deleteProperties: 'temp_a, temp_b', ...id });
      const unset = await page.evaluate(() => window.__callArgs.filter((c) => c[0] === 'ta.userUnset').map((c) => c[1][0]));
      check('S21 사용자 속성 삭제 → 속성마다 userUnset, 유저 삭제 안 함', r1 === 'success' && JSON.stringify(unset) === '["temp_a","temp_b"]' && (await callCount(page, 'ta.userDel')) === 0 && (await callCount(page, 'ta.userDelete')) === 0, `${r1} ${JSON.stringify(unset)}`);
      await run(page, { tagType: 'setSuperProperties', superProperties: [{ name: 'sp_a', value: '1' }, { name: 'sp_b', value: '2' }, { name: 'sp_c', value: '3' }], ...id });
      const r2 = await runWithin(page, { tagType: 'unsetSuperProperties', unsetSuperProperties: 'sp_a,sp_b', ...id });
      const left = await page.evaluate(() => Object.keys(window.ta.getSuperProperties()));
      check('S21 공통 속성 해제 → 적은 것만 빠짐', r2 === 'success' && JSON.stringify(left) === '["sp_c"]', `${r2} ${JSON.stringify(left)}`);
      const r3 = await runWithin(page, { tagType: 'clearSuperProperties', ...id });
      const left2 = await page.evaluate(() => Object.keys(window.ta.getSuperProperties()));
      check('S21 공통 속성 전체삭제', r3 === 'success' && left2.length === 0, `${r3} ${JSON.stringify(left2)}`);
      const r4 = await runWithin(page, { tagType: 'timeEvent', timeEventName: 'harness_timer', instanceNameOther: 'thinkingdata', enableLogging: true });
      check('S21 thinkingdata 이름으로 시간측정', r4 === 'success', r4);
      const r5 = await runWithin(page, { tagType: 'autoTrackSinglePage', ...id });
      const q = await page.evaluate(() => window.__callArgs.filter((c) => c[0] === 'ta.quick').map((c) => c[1][0]));
      const miss = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'call-missing').map((c) => c[1]));
      check('S21 단일 페이지 조회 → quick(autoTrack), 없는 함수 호출 없음', r5 === 'success' && JSON.stringify(q) === '["autoTrack"]' && miss.length === 0, `${r5} ${JSON.stringify(q)} ${JSON.stringify(miss)}`);
      check('S21 권한 위반 없음', (await permErrors(page)).length === 0, JSON.stringify(await permErrors(page)));
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
})();
