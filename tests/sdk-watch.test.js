// tests/sdk-watch.js 의 판단 시험(네트워크 없이). 돌리기: node tests/sdk-watch.test.js (종료 코드 0 = 통과)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const w = require('./sdk-watch');

let failures = 0;
function t(name, fn) {
  try { fn(); console.log('PASS  ' + name); } catch (e) { failures++; console.log('FAIL  ' + name + '  — ' + e.message); }
}

// 분석 SDK 문서 원문 그대로(중국어 쪽 2026-12-28, 한국어 쪽 2026-12-21)
const ZH_ANALYTICS = [
  '**最新版本:** v2.7.2', '', '**更新时间:** 2026-12-23', '',
  '**资源下载:** [源代码](https://github.com/ThinkingDataAnalytics/js-sdk/tags) [下载](https://download.thinkingdata.cn/client/JavaScript/ta_js_sdk_v2.7.2.zip)',
].join('\n');
const KO_ANALYTICS = [
  '**최신 버전:** v2.7.1', '', '**업데이트 시간:** 2026-12-16', '',
  '**리소스 다운로드:** [소스 코드](https://github.com/ThinkingDataAnalytics/js-sdk/tags) [다운로드](https://download.thinkingdata.cn/client/JavaScript/ta_js_sdk_v2.7.1.zip)',
].join('\n');

t('버전 비교', () => {
  assert.strictEqual(w.compareVersions('1.5.0', '1.3.0'), 1);
  assert.strictEqual(w.compareVersions('1.3.0', '1.3.0'), 0);
  assert.strictEqual(w.compareVersions('1.10.0', '1.9.9'), 1);
  assert.strictEqual(w.compareVersions('2.0.0', '10.0.0'), -1);
});

t('문서에서 최신 버전 읽기: 중국어 쪽, 다운로드 링크도', () => {
  const r = w.parseDocVersion(ZH_ANALYTICS);
  assert.strictEqual(r.version, '2.7.2');
  assert.strictEqual(r.zipUrl, 'https://download.thinkingdata.cn/client/JavaScript/ta_js_sdk_v2.7.2.zip');
});

t('문서에서 최신 버전 읽기: 한국어 쪽(콜론이 굵게 안)', () => {
  assert.strictEqual(w.parseDocVersion(KO_ANALYTICS).version, '2.7.1');
});

// 콜론이 전각이고 굵게 밖에 있는 모양(본사 다른 SDK 문서가 쓴다)
t('문서에서 최신 버전 읽기: 전각 콜론', () => {
  assert.strictEqual(w.parseDocVersion('**最新版本**：v2.7.2').version, '2.7.2');
});

t('문서에 [최신 버전] 줄이 없으면 다운로드 파일 이름으로', () => {
  const md = '[下载](https://download.thinkingdata.cn/client/JavaScript/ta_js_sdk_v2.7.2.zip)';
  assert.strictEqual(w.parseDocVersion(md).version, '2.7.2');
});

t('다른 SDK 의 파일 이름은 버전으로 읽지 않는다', () => {
  const md = '[下载](https://download.thinkingdata.cn/client/MPMG/web_td_strategy_v1.5.0.zip)';
  assert.strictEqual(w.parseDocVersion(md), null);
});

t('읽을 것이 없으면 null', () => {
  assert.strictEqual(w.parseDocVersion('# 페이지가 바뀜'), null);
});

t('지금 template.tpl 에서 분석 SDK 주소와 모듈 버전 읽기', () => {
  const tpl = fs.readFileSync(path.join(__dirname, '..', 'template.tpl'), 'utf8');
  const v = w.parseTemplateVersions(tpl);
  assert.match(v.sdkUrl, /^https:\/\/cdn\.jsdelivr\.net\/npm\/thinkingdata-browser@\d+\.\d+\.\d+\/thinkingdata\.umd\.min\.js$/);
  assert.deepStrictEqual(Object.keys(v.modules).sort(), ['contentui', 'experiment', 'remoteconfig', 'strategy']);
  for (const k of Object.keys(v.modules)) assert.match(v.modules[k], /^\d+\.\d+\.\d+$/);
});

// 2026-12-28 모듈 네 개는 npm 최신 버전과 비교한다
const CURRENT = { strategy: '1.5.3', contentui: '1.0.2', remoteconfig: '1.3.5', experiment: '1.1.1' };
const SAME = { strategy: { version: '1.5.3' }, contentui: { version: '1.0.2' }, remoteconfig: { version: '1.3.5' }, experiment: { version: '1.1.1' } };

t('npm 응답에서 최신 버전 읽기, 시험판이나 빈 응답은 null', () => {
  assert.deepStrictEqual(w.parseNpmLatest({ name: 'thinkingdata-strategy', version: '1.5.4', dependencies: { 'thinkingdata-rcc': '1.3.6' } }), { version: '1.5.4', dependencies: { 'thinkingdata-rcc': '1.3.6' } });
  assert.strictEqual(w.parseNpmLatest({ version: '1.6.0-beta.1' }), null);
  assert.strictEqual(w.parseNpmLatest({}), null);
  assert.strictEqual(w.parseNpmLatest(null), null);
});

t('모듈: 더 새 버전이면 알림 하나, 같거나 낮으면 없음', () => {
  assert.deepStrictEqual(w.moduleFindings(CURRENT, SAME), []);
  const f = w.moduleFindings(CURRENT, { ...SAME, strategy: { version: '1.6.0', dependencies: { 'thinkingdata-rcc': '1.4.0' } }, remoteconfig: { version: '1.3.4' } });
  assert.strictEqual(f.length, 1);
  assert.strictEqual(f[0].title, '웹 SDK 새 버전: strategy 1.6.0 (템플릿은 1.5.3)');
  assert.match(f[0].body, /npmjs\.com\/package\/thinkingdata-strategy/);
  assert.match(f[0].body, /thinkingdata-rcc 1\.4\.0/); // 함께 올릴 버전
  assert.match(f[0].body, /inject_script/);
});

t('모듈: 버전을 못 읽으면 모듈마다 따로 알림(제목은 매번 같게)', () => {
  const f = w.moduleFindings(CURRENT, { ...SAME, contentui: null, experiment: null });
  assert.deepStrictEqual(f.map((x) => x.title), ['SDK 버전 점검: npm 에서 contentui 버전을 못 읽음', 'SDK 버전 점검: npm 에서 experiment 버전을 못 읽음']);
});

// 템플릿 상수 모양이 바뀌어 버전을 못 읽으면 비교가 조용히 꺼진다
t('모듈: 템플릿에서 버전을 못 읽으면 알림', () => {
  const f = w.moduleFindings({ ...CURRENT, strategy: undefined }, SAME);
  assert.strictEqual(f.length, 1);
  assert.strictEqual(f[0].title, 'SDK 버전 점검: 템플릿에서 strategy 버전을 못 읽음');
  assert.strictEqual(f[0].dedupe, 'open');
});

t('분석 SDK: 문서가 고정 버전보다 새 버전일 때만 알림', () => {
  assert.strictEqual(w.analyticsNewVersionFinding({ served: '2.7.2', docs: '2.7.3' }).title, '분석 SDK 새 버전: 2.7.3 (템플릿은 2.7.2)');
  assert.strictEqual(w.analyticsNewVersionFinding({ served: '2.7.2', docs: '2.7.2' }), null);
  assert.strictEqual(w.analyticsNewVersionFinding({ served: '2.7.2', docs: '2.7.1' }), null);
  assert.strictEqual(w.analyticsNewVersionFinding({ served: '2.7.2', docs: null }), null);
});

// 2026-12-28 새 눈 검토: 주소를 고정한 뒤로 새 버전을 알 곳이 문서뿐인데, 문서를 못 읽으면 조용히 지나갔다
t('분석 SDK: 문서에서 버전을 못 읽으면 이유와 함께 알림', () => {
  const f = w.analyticsDocsUnknownFinding({ error: 'HTTP 500' });
  assert.strictEqual(f.title, 'SDK 버전 점검: 문서에서 analytics 버전을 못 읽음');
  assert.strictEqual(f.dedupe, 'open');
  assert.match(f.body, /HTTP 500/);
  assert.strictEqual(w.analyticsDocsUnknownFinding(null).title, f.title);
  assert.strictEqual(w.analyticsDocsUnknownFinding({ version: '2.7.2' }), null);
});

t('분석 SDK: 템플릿이 불러오는 버전이 시험한 버전과 다를 때만 바뀜', () => {
  assert.strictEqual(w.analyticsState('2.7.1', '2.7.1').changed, false);
  assert.strictEqual(w.analyticsState('2.8.0', '2.7.1').changed, true);
  assert.strictEqual(w.analyticsState(null, '2.7.1').changed, false);
});

t('분석 SDK: 버전을 모르면 알림', () => {
  assert.strictEqual(w.analyticsUnknownFinding(null).title, 'SDK 버전 점검: jsdelivr 에서 분석 SDK 버전을 못 읽음');
  assert.strictEqual(w.analyticsUnknownFinding('2.7.1'), null);
});

t('분석 SDK 시험 결과 알림: 통과·실패 제목과 로그', () => {
  const ok = w.analyticsFinding({ served: '2.8.0', tested: '2.7.1', docs: '2.8.0' }, 0, 'ALL PASS');
  assert.strictEqual(ok.title, '분석 SDK 2.8.0 로 템플릿 시험 통과');
  assert.match(ok.body, /tests\/sdk-tested\.json/);
  const bad = w.analyticsFinding({ served: '2.8.0', tested: '2.7.1', docs: '2.8.0' }, 1, 'FAIL  S1 무엇\n1 FAILED');
  assert.strictEqual(bad.title, '분석 SDK 2.8.0 에서 템플릿 시험 실패');
  assert.match(bad.body, /FAIL {2}S1/);
});

t('분석 SDK 시험 실패 알림: 로그 끝보다 앞에 있는 FAIL 줄도 본문에', () => {
  // 2026-12-21 PR #7 첫 실행: 84개 중 1개 실패인데 끝 30줄이 모두 PASS 라 어느 시험인지 안 보였다
  const log = ['PASS  S0 a', 'FAIL  S5 앞쪽 실패  — x', ...Array.from({ length: 60 }, (_, i) => `PASS  S9 뒤 ${i}`), '', '1 FAILED'].join('\n');
  const bad = w.analyticsFinding({ served: '2.8.0', tested: '2.7.1', docs: '2.8.0' }, 1, log);
  assert.match(bad.body, /FAIL {2}S5 앞쪽 실패/);
});

// 2026-12-21 새 눈 검토에서 나온 것
t('[최신 버전] 줄보다 다운로드 파일이 새 버전이면 더 높은 쪽과 그 파일', () => {
  const md = '**最新版本:** v2.7.2\n[下载](https://download.thinkingdata.cn/client/JavaScript/ta_js_sdk_v2.7.3.zip)';
  const r = w.parseDocVersion(md);
  assert.strictEqual(r.version, '2.7.3');
  assert.match(r.zipUrl, /v2\.7\.3\.zip$/);
});

t('못 읽음 알림: 이유(네트워크 오류 등)를 본문에, 열린 이슈만 보고 거름', () => {
  const f = w.moduleFindings(CURRENT, { ...SAME, strategy: { error: 'fetch failed' } });
  assert.strictEqual(f.length, 1);
  assert.match(f[0].body, /fetch failed/);
  assert.strictEqual(f[0].dedupe, 'open');
  const a = w.analyticsUnknownFinding(null, 'HEAD 503');
  assert.match(a.body, /HEAD 503/);
  assert.strictEqual(a.dedupe, 'open');
});

t('새 버전 알림은 닫힌 이슈까지 보고 거름, 시험의 모듈 주소도 고치라고 안내', () => {
  for (const k of ['strategy', 'experiment']) {
    const f = w.moduleFindings(CURRENT, { ...SAME, [k]: { version: '9.0.0' } });
    assert.strictEqual(f[0].dedupe, 'all');
    assert.match(f[0].body, /browser-harness\.js` 의 `MODULE_URLS`/);
  }
});

t('분석 SDK 시험 실패 안내: 회사 서버 주소는 권한 안이라 [SDK CDN URL] 칸만 바꿔도 됨', () => {
  const bad = w.analyticsFinding({ served: '2.8.0', tested: '2.7.1' }, 1, 'FAIL  S1 x');
  assert.match(bad.body, /sdk\.apps\.thinkingai\.io\/web\//);
  assert.match(bad.body, /SDK CDN URL/);
  assert.doesNotMatch(bad.body, /권한을 함께 바꿔/);
  assert.match(bad.body, /템플릿에 고정한 주소 말고/);
});

t('알림 파일 쓰기: 거르는 범위 N.dedupe (기본 all)', () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sdkw-'));
  w.writeFindings(dir, [{ title: 'a', body: 'A', dedupe: 'open' }, { title: 'b', body: 'B' }]);
  assert.strictEqual(fs.readFileSync(path.join(dir, '1.dedupe'), 'utf8'), 'open');
  assert.strictEqual(fs.readFileSync(path.join(dir, '2.dedupe'), 'utf8'), 'all');
});

t('알림 파일 쓰기: 번호 순서대로 N.title · N.md', () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sdkw-'));
  w.writeFindings(dir, [{ title: 'a', body: 'A' }]);
  w.writeFindings(dir, [{ title: 'b', body: 'B' }]);
  assert.deepStrictEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.title')).sort(), ['1.title', '2.title']);
  assert.strictEqual(fs.readFileSync(path.join(dir, '2.md'), 'utf8'), 'B');
});

t('시험한 분석 SDK 버전 파일', () => {
  const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'sdk-tested.json'), 'utf8'));
  assert.match(j['thinkingdata-browser'], /^\d+\.\d+\.\d+$/);
});

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
