// 시험 템플릿(make_probe.py)을 게시한 GTM 컨테이너를 실제로 불러, 모듈 콜백이 GTM 을 거쳐 동작하는지 본다.
// 컨테이너 태그: init(모든 페이지, 실험·운영 켬, 수집 서버 https://receiver.test.invalid/sync_js),
//               실험 값 읽기·실험 노출(맞춤 이벤트 te_experiment_error 트리거, 피처 btn·n·b·j)
// 돌리기: npm i --no-save playwright-core && node tests/gtm-live/live_gtm.js <GTM-컨테이너ID> "<chrome 실행 파일>"
// 수집 서버는 가짜 도메인이라 모두 가로챈다. GTM 은 템플릿 push 를 window.dataLayer 에 {value: {...}} 로 감싸 두므로 풀어서 본다.
const { chromium } = require('playwright-core');
const http = require('http');
const GTM_ID = process.argv[2];
const html = `<!doctype html><html><head><title>gtm live probe</title>
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${GTM_ID}');</script>
</head><body>probe</body></html>`;
const server = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(html); });
let failures = 0;
const check = (n, c, d) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) failures++; };
(async () => {
  await new Promise((r) => server.listen(18091, r));
  const browser = await chromium.launch({ executablePath: process.argv[3] });
  try {
    const ctx = await browser.newContext();
    const receiver = [];
    await ctx.route('**://receiver.test.invalid/**', (route) => {
      const u = route.request().url(); receiver.push(u);
      if (u.includes('/v1/remote-config/get') || u.includes('/v1/remote-config/debug')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":-1,"msg":"mock fail"}' });
      if (u.includes('/v1/remote-config/config')) return route.fulfill({ status: 500, body: 'mock' });
      if (u.includes('/config?appid=')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":0,"data":{"disable_event_list":[]}}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":0}' });
    });
    // 모듈 SDK 가 전역에 붙는 순간 init 을 감싸, GTM 이 실제로 넘긴 설정을 잡아 둔다(동작은 그대로 원본 init 에 넘김)
    await ctx.addInitScript(() => {
      window.__cfg = {};
      ['TDExperiment', 'TDStrategy'].forEach((name) => {
        let v;
        Object.defineProperty(window, name, { configurable: true, get() { return v; }, set(nv) {
          v = nv;
          try { const orig = nv.init; nv.init = function (cfg) { window.__cfg[name] = { cfg, thisOk: this === nv }; return orig.apply(this, arguments); }; }
          catch (e) { window.__hookErr = String(e); }
        } });
      });
    });
    const page = await ctx.newPage();
    const logs = [];
    page.on('console', (m) => logs.push(m.text()));
    page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message));
    const scripts = [];
    page.on('request', (r) => { if (r.resourceType() === 'script') scripts.push(r.url()); });
    await page.goto('http://localhost:18091/');
    const wait = (ev, ms = 20000) => page.waitForFunction((e) => (window.dataLayer || []).some((x) => x && (x.value || x).event === e), ev, { timeout: ms }).then(() => true, () => false);

    check('게시 버전의 init 태그 실행(te_probe_init_done)', await wait('te_probe_init_done'));
    const mods = scripts.filter((u) => u.includes('cdn.jsdelivr.net/npm/thinkingdata-'));
    check('불러온 순서 = 분석 → 구성 센터 → 실험 → 팝업 → 운영', mods.length === 5 && mods[1].includes('/thinkingdata-rcc@') && mods[2].includes('/thinkingdata-experiment@') && mods[3].includes('/thinkingdata-content-ui@') && mods[4].includes('/thinkingdata-strategy@'), JSON.stringify(mods));
    const cfgInfo = await page.evaluate(() => {
      const e = window.__cfg.TDExperiment, s = window.__cfg.TDStrategy;
      return { hookErr: window.__hookErr || null,
        exp: e && { thisOk: e.thisOk, onFetchSuccess: typeof e.cfg.onFetchSuccess, onFetchFailure: typeof e.cfg.onFetchFailure, appId: e.cfg.appId, serverUrl: e.cfg.serverUrl, auto: e.cfg.automaticExposureTracking },
        str: s && { thisOk: s.thisOk, triggerListener: typeof s.cfg.triggerListener, serverUrl: s.cfg.serverUrl } };
    });
    check('GTM 이 TDExperiment.init 을 찾아 부름(this = TDExperiment)', cfgInfo.exp && cfgInfo.exp.thisOk, JSON.stringify(cfgInfo));
    check('설정 안 함수 onFetchSuccess·onFetchFailure 가 함수로 넘어옴', cfgInfo.exp && cfgInfo.exp.onFetchSuccess === 'function' && cfgInfo.exp.onFetchFailure === 'function');
    check('GTM 이 TDStrategy.init 을 찾아 부름, triggerListener 가 함수', cfgInfo.str && cfgInfo.str.thisOk && cfgInfo.str.triggerListener === 'function');
    check('SDK 가 부른 onFetchFailure → te_experiment_error(code -1)', await wait('te_experiment_error'), JSON.stringify(await page.evaluate(() => window.dataLayer.map((x) => x.value || x).find((x) => x.event === 'te_experiment_error'))));
    check('te_experiment_error 트리거로 실험 값 태그 실행 → te_experiment_value', await wait('te_experiment_value'), JSON.stringify(await page.evaluate(() => window.dataLayer.map((x) => x.value || x).find((x) => x.event === 'te_experiment_value'))));
    const rc = receiver.filter((u) => u.includes('/v1/remote-config/'));
    check('구성 센터 요청 주소에 /sync_js 없음', rc.length > 0 && rc.every((u) => u.startsWith('https://receiver.test.invalid/v1/remote-config/')), rc.join(' '));

    // 콜백을 직접 불러 GTM 을 거친 dataLayer 연결과 데이터 모델 합치기를 본다
    await page.evaluate(() => window.__cfg.TDExperiment.cfg.onFetchSuccess());
    check('onFetchSuccess → te_experiment_ready', await wait('te_experiment_ready', 5000));
    await page.evaluate(() => window.__cfg.TDStrategy.cfg.triggerListener({ taskId: 't1', content: { title: 'a', extra_old: 'x' } }));
    await page.waitForTimeout(300);
    await page.evaluate(() => window.__cfg.TDStrategy.cfg.triggerListener({ taskId: 't2', content: { title: 'b' } }));
    await page.waitForTimeout(500);
    const model = await page.evaluate((id) => { const g = window.google_tag_manager && window.google_tag_manager[id]; return g && g.dataLayer ? JSON.stringify(g.dataLayer.get('te_strategy')) : 'no model'; }, GTM_ID);
    const trig = await page.evaluate(() => window.dataLayer.map((x) => x.value || x).filter((x) => x.event === 'te_strategy_trigger').length);
    check('triggerListener → te_strategy_trigger 2번', trig === 2, String(trig));
    const uniq = await page.evaluate(() => window.dataLayer.map((x) => x.value || x).filter((x) => x.event && x.event.indexOf('te_') === 0).map((x) => x.event + '#' + x['gtm.uniqueEventId']));
    check('GTM 이 te_ 이벤트마다 이벤트 번호를 붙임(트리거 대상)', uniq.length >= 5 && uniq.every((u) => /#\d+$/.test(u)), uniq.join(' '));
    check('GTM 데이터 모델의 te_strategy 에 앞 작업 키(extra_old)가 남지 않음', model === JSON.stringify({ taskId: 't2', content: { title: 'b' } }), model);
    check('페이지 오류 없음', !logs.some((l) => l.startsWith('PAGEERROR')), logs.filter((l) => l.startsWith('PAGEERROR')).join(' | '));
    await ctx.close();
  } finally { await browser.close(); server.close(); }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
})();
