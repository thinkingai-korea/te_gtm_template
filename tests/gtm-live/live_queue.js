// 시험 템플릿(make_probe.py)을 게시한 GTM 컨테이너로 [SDK 를 받는 동안 실행된 태그 모으기](v2.3.1)를 실제 GTM 에서 본다.
// 컨테이너 태그: initFull(초기화 - 모든 페이지 트리거, 수집 서버 https://receiver.test.invalid/sync_js),
//               login(accountId probe_user) = 페이지뷰 트리거, track(probe_queued, price=1200) = DOM 사용 가능 트리거.
//               같은 트리거의 태그는 실행 순서가 정해져 있지 않아서 트리거를 나눴다(페이지뷰가 DOM 사용 가능보다 먼저, Google 도움말 7679319).
// 분석 SDK 파일을 2초 늦게 주어, 두 태그가 SDK 를 받는 동안 실행되게 만든다.
// 돌리기: npm i --no-save playwright-core && node tests/gtm-live/live_queue.js <GTM-컨테이너ID> "<chrome 실행 파일>"
// 수집 서버는 가짜 도메인이라 모두 가로챈다. 실제 수집 서버로 아무것도 나가지 않는다.
const { chromium } = require('playwright-core');
const http = require('http');
const GTM_ID = process.argv[2];
const html = `<!doctype html><html><head><title>gtm live queue probe</title>
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${GTM_ID}');</script>
</head><body>probe</body></html>`;
const server = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(html); });
let failures = 0;
const check = (n, c, d) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) failures++; };
// SDK 는 이벤트를 주소의 data=(base64)로 보낸다
const sentText = (urls) => urls.map((u) => { let out = u; try { for (const [, v] of new URL(u).searchParams) out += ' ' + Buffer.from(v, 'base64').toString('utf8'); } catch (e) { /* 그대로 */ } return out; }).join('\n');

(async () => {
  await new Promise((r) => server.listen(18092, r));
  const browser = await chromium.launch({ executablePath: process.argv[3] });
  try {
    for (const delay of [2000, 0]) {
      const ctx = await browser.newContext();
      const receiver = [];
      await ctx.route('**://receiver.test.invalid/**', (route) => {
        receiver.push(route.request().url());
        if (route.request().url().includes('/config?appid=')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":0,"data":{"disable_event_list":[]}}' });
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"code":0}' });
      });
      let sdkRequestedAt = 0;
      await ctx.route('**/npm/thinkingdata-browser**', async (route) => {
        sdkRequestedAt = Date.now();
        if (delay) await new Promise((r) => setTimeout(r, delay));
        route.continue();
      });
      const page = await ctx.newPage();
      const logs = [];
      page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message));
      // 초기화 태그가 넣은 SDK 스크립트가 load 를 붙잡는다 — load 까지 기다리면 SDK 를 다 받은 뒤라 받는 중을 못 본다
      await page.goto('http://localhost:18092/', { waitUntil: 'domcontentloaded' });
      const label = delay ? `SDK ${delay}ms 늦게` : 'SDK 바로';
      if (delay) {
        // SDK 를 받는 중일 때 모든 페이지 태그가 이미 실행돼 대기열에 들어가 있어야 한다
        await page.waitForFunction(() => window.te_sdk_loading === true, null, { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(800);
        const mid = await page.evaluate(() => ({ loading: window.te_sdk_loading, queued: (window.te_gtm_queue || []).map((q) => q.method), ta: typeof window.ta }));
        check(`${label}: 받는 중에 login·track 이 대기열에 있음`, mid.loading === true && JSON.stringify(mid.queued) === '["login","track"]' && mid.ta === 'undefined', JSON.stringify(mid));
      }
      await page.waitForFunction(() => window.te_sdk_ready === true, null, { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(2000);
      // ta 바인딩이 없으면 대기열은 thinkingdata 로 보내진다 — 계정 ID 는 둘 중 있는 쪽에서 읽고, 어느 쪽인지 함께 적는다
      const st = await page.evaluate(() => { const sdk = window.ta || window.thinkingdata; return { loading: window.te_sdk_loading, q: (window.te_gtm_queue || []).length, bound: window.ta ? 'ta' : 'thinkingdata', acc: sdk && sdk.getAccountId() }; });
      check(`${label}: init 뒤 대기열 비고 받는 중 표시 꺼짐, 계정 ID 들어감`, st.loading === false && st.q === 0 && st.acc === 'probe_user', JSON.stringify(st));
      const text = sentText(receiver);
      check(`${label}: probe_queued 가 계정 ID·속성과 함께 수집 서버로 감`, text.includes('"#event_name":"probe_queued"') && text.includes('"#account_id":"probe_user"') && text.includes('"price":1200'), `요청 ${receiver.length}건, SDK 요청 ${sdkRequestedAt ? '있음' : '없음'}`);
      check(`${label}: 페이지 오류 없음`, !logs.length, logs.join(' | '));
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
})();
