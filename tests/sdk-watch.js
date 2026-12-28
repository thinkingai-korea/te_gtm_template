// SDK 새 버전 점검. GitHub Actions(.github/workflows/sdk-watch.yml)가 매일 부른다.
//
// 왜(2026-12-21):
// - 템플릿은 분석 SDK 를 버전 고정 jsdelivr 주소로 불러온다(2026-12-28 부터. 버전 없는 주소는 2.7.2 에서 깨졌다).
//   본사 문서의 최신 버전이 고정 버전보다 높으면 알리고, 고정 버전이 sdk-tested.json 과 다르면 템플릿 시험을 돌린다.
// - 구성 센터·A/B 실험·팝업(Content UI)·운영 클라이언트 트리거 웹 SDK 도 버전 고정 jsdelivr 주소로 불러온다(2026-12-28 부터).
//   npm 최신 버전이 템플릿 버전보다 높으면 알린다.
//
// 쓰는 법(저장소 루트에서, Node 18+):
//   node tests/sdk-watch.js check [출력 폴더]
//     → 출력 폴더(기본 sdk-watch-out)에 알림 후보 N.title·N.md 와 state.json.
//       표준 출력에 GITHUB_OUTPUT 줄(analytics_changed=true|false 등).
//   node tests/sdk-watch.js analytics <시험 종료 코드> <시험 로그 파일> [출력 폴더]
//     → 분석 SDK 시험 결과 알림을 더한다(버전이 바뀌었거나 시험이 실패했을 때).
//   시험: node tests/sdk-watch.test.js
const fs = require('fs');
const path = require('path');

const DOCS_MD = 'https://docs.apps.thinkingai.io/docs/zh/61/';
const DOCS_PAGE = 'https://docs.apps.thinkingai.io/?code=';
const NPM_LATEST = 'https://registry.npmjs.org/';
const SDKS = {
  analytics: { doc: 'installation_menu/installation_guide/client_sdk_menu/javascript_sdk_installation', code: 'javascript_sdk_installation', zip: 'ta_js_sdk' },
  strategy: { code: 'js_td_sdk', npm: 'thinkingdata-strategy', name: '운영 클라이언트 트리거(TDStrategy)', urlConst: 'STRATEGY_URL' },
  contentui: { code: 'js_td_sdk', npm: 'thinkingdata-content-ui', name: '팝업(TDContentUI)', urlConst: 'CONTENT_UI_URL' },
  remoteconfig: { code: 'config_integration_js_sdk', npm: 'thinkingdata-rcc', name: '구성 센터(TDRemoteConfig)', urlConst: 'REMOTE_CONFIG_URL' },
  experiment: { code: 'experiment_js_sdk', npm: 'thinkingdata-experiment', name: 'A/B 실험(TDExperiment)', urlConst: 'EXPERIMENT_URL' },
};
const MODULE_KEYS = ['strategy', 'contentui', 'remoteconfig', 'experiment'];
const TESTED_FILE = path.join(__dirname, 'sdk-tested.json');

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// 문서 쪽 원문(md)에서 분석 SDK 의 최신 버전. [최신 버전] 줄과 다운로드 파일 이름 가운데 높은 쪽.
function parseDocVersion(md) {
  const zipRe = new RegExp('https?://download\\.thinkingdata\\.cn/client/[^\\s)"\']*/' + SDKS.analytics.zip + '_v(\\d+(?:\\.\\d+)+)\\.zip');
  const zip = zipRe.exec(md);
  const latest = /(?:最新版本|최신\s*버전)[*\s]*[:：][*\s]*v?(\d+(?:\.\d+)+)/.exec(md);
  const cands = [latest && latest[1], zip && zip[1]].filter(Boolean).sort(compareVersions);
  const version = cands.length ? cands[cands.length - 1] : null;
  return version ? { version, zipUrl: zip ? zip[0] : null } : null;
}

// npm 의 [최신] 응답에서 버전과 함께 맞춰야 하는 패키지. 시험판(1.6.0-beta.1 같은)은 읽지 않는다
function parseNpmLatest(json) {
  if (!json || !/^\d+(\.\d+)+$/.test(json.version || '')) return null;
  return { version: json.version, dependencies: json.dependencies || {} };
}

function parseTemplateVersions(tpl) {
  const sdkUrl = (/const SDK_URL_DEFAULT = '([^']+)'/.exec(tpl) || [])[1] || null;
  const modules = {};
  for (const k of MODULE_KEYS) {
    const m = new RegExp('const ' + SDKS[k].urlConst + " = 'https://[^']*/npm/" + SDKS[k].npm + "@(\\d+(?:\\.\\d+)+)/").exec(tpl);
    if (m) modules[k] = m[1];
  }
  return { sdkUrl, modules };
}

function moduleUnknownFinding(where, key, body) {
  return { title: `SDK 버전 점검: ${where}에서 ${key} 버전을 못 읽음`, dedupe: 'open', body: body.join('\n\n') };
}

function moduleSteps(sdk, latest) {
  const deps = Object.entries(latest.dependencies || {}).map(([name, v]) => `${name} ${v}`);
  return [
    `- npm: https://www.npmjs.com/package/${sdk.npm}`,
    `- 문서: ${DOCS_PAGE}${sdk.code}`,
    `- 함께 맞춰야 하는 버전: ${deps.length ? deps.join(', ') : '(적혀 있지 않음)'}`,
    '',
    '올리는 순서',
    '1. 업데이트 로그에서 바뀐 점을 보고, 구성 센터 · 실험 · 팝업 · 운영 SDK 를 서로 맞는 버전으로 함께 올립니다.',
    `2. jsdelivr 에 그 버전의 브라우저용 파일(지금 주소와 같은 이름)이 있는지 확인하고 template.tpl 의 \`${sdk.urlConst}\` 와 \`inject_script\` 권한을 함께 바꿉니다.`,
    '3. `tests/browser-harness.js` 의 `MODULE_URLS` 도 함께 바꾸고 `tests/browser-harness.js`, `tests/gtm-live` 시험을 돌립니다.',
    '4. template.tpl 을 커밋한 뒤 그 커밋 번호로 metadata.yaml 맨 위 sha·changeNotes 를 따로 커밋합니다.',
  ];
}

// latest: 모듈마다 npm 에서 읽은 { version, dependencies } 또는 { error }
function moduleFindings(templateModules, latest) {
  const out = [];
  for (const k of MODULE_KEYS) {
    const sdk = SDKS[k];
    const cur = templateModules[k];
    const d = latest[k];
    if (!cur) {
      out.push(moduleUnknownFinding('템플릿', k, [
        `template.tpl 의 \`${sdk.urlConst}\` 에서 ${sdk.name} 버전을 읽지 못해 새 버전과 비교할 수 없습니다.`,
        '주소 모양이 바뀌었으면 `tests/sdk-watch.js` 의 `parseTemplateVersions` 를 고쳐 주세요.',
      ]));
    } else if (!d || !d.version) {
      out.push(moduleUnknownFinding('npm ', k, [
        `npm 패키지 ${sdk.npm} 에서 ${sdk.name} 웹 SDK 버전을 읽지 못했습니다.`,
        `이유: ${d && d.error ? d.error : '응답은 받았지만 버전을 찾지 못함'}`,
        '네트워크 오류면 다음 점검에서 다시 봅니다. 응답 모양이 바뀌었으면 `tests/sdk-watch.js` 의 읽는 방법을 고쳐 주세요. 이 이슈를 닫은 뒤에도 계속 못 읽으면 새 이슈가 생깁니다.',
      ]));
    } else if (compareVersions(d.version, cur) > 0) {
      out.push({
        title: `웹 SDK 새 버전: ${k} ${d.version} (템플릿은 ${cur})`,
        dedupe: 'all',
        body: [
          `${sdk.name} 웹 SDK 최신 버전이 ${d.version} 입니다. 템플릿은 ${cur} 을 불러옵니다.`,
          ...moduleSteps(sdk, d),
        ].join('\n'),
      });
    }
  }
  return out;
}

function analyticsState(served, tested) {
  return { served, tested, changed: Boolean(served) && served !== tested };
}

// 템플릿이 고정한 분석 SDK 보다 새 버전이 문서에 있으면 알린다(고정했으므로 고객 사이트에는 저절로 가지 않는다)
function analyticsNewVersionFinding(state) {
  if (!state.served || !state.docs || compareVersions(state.docs, state.served) <= 0) return null;
  return {
    title: `분석 SDK 새 버전: ${state.docs} (템플릿은 ${state.served})`,
    dedupe: 'all',
    body: [
      `본사 문서의 분석 SDK 최신 버전이 ${state.docs} 입니다. 템플릿은 ${state.served} 으로 고정돼 있어 고객 사이트에는 새 버전이 저절로 가지 않습니다.`,
      `- 문서: ${DOCS_PAGE}${SDKS.analytics.code}`,
      '',
      '올리는 순서',
      '1. 업데이트 로그에서 바뀐 점을 보고, jsdelivr 의 그 버전에 `thinkingdata.umd.min.js` 가 있는지 확인합니다.',
      '2. template.tpl 의 `SDK_URL_DEFAULT` · `sdkUrl` 기본값 · `inject_script` 권한, `tests/browser-harness.js` 의 `SDK_URL_PINNED`, `tests/gtm-live/make_probe.py`, `tests/sdk-tested.json` 을 함께 바꾸고 시험을 돌립니다.',
      '3. 지금까지의 고정 주소도 이미 만든 태그에 저장돼 있으니 새 주소로 바꿔 부르게 합니다(`SDK_URL_LEGACY` 를 다루는 곳).',
      '4. template.tpl 을 커밋한 뒤 그 커밋 번호로 metadata.yaml 맨 위 sha·changeNotes 를 따로 커밋합니다.',
    ].join('\n'),
  };
}

// 주소를 고정한 뒤로 새 버전을 알 곳은 본사 문서뿐이다. 문서를 못 읽으면 조용히 지나가지 않고 알린다
function analyticsDocsUnknownFinding(doc) {
  if (doc && doc.version) return null;
  return {
    title: 'SDK 버전 점검: 문서에서 analytics 버전을 못 읽음',
    dedupe: 'open',
    body: [
      `본사 문서 ${DOCS_PAGE}${SDKS.analytics.code} 에서 분석 SDK 버전을 읽지 못해 새 버전이 나왔는지 알 수 없습니다.`,
      `이유: ${doc && doc.error ? doc.error : '문서는 받았지만 [최신 버전] 줄과 다운로드 링크가 없음'}`,
      '네트워크 오류면 다음 점검에서 다시 봅니다. 문서 모양이 바뀌었으면 `tests/sdk-watch.js` 의 읽는 방법을 고쳐 주세요. 이 이슈를 닫은 뒤에도 계속 못 읽으면 새 이슈가 생깁니다.',
    ].join('\n\n'),
  };
}

function analyticsUnknownFinding(served, reason) {
  if (served) return null;
  return {
    title: 'SDK 버전 점검: jsdelivr 에서 분석 SDK 버전을 못 읽음',
    dedupe: 'open',
    body: [
      '템플릿 기본 주소(`SDK_URL_DEFAULT`)에서 분석 SDK 버전을 읽지 못했습니다.',
      `이유: ${reason || '응답에 \`x-jsd-version\` 머리글이 없고 주소에도 버전이 없음'}`,
      '네트워크 오류면 다음 점검에서 다시 봅니다. 주소나 CDN 이 바뀌었으면 `tests/sdk-watch.js` 를 고쳐 주세요. 이 이슈를 닫은 뒤에도 계속 못 읽으면 새 이슈가 생깁니다.',
    ].join('\n\n'),
  };
}

function analyticsFinding(state, exitCode, log) {
  const ok = String(exitCode) === '0';
  const all = String(log || '').trim().split('\n');
  const failed = all.filter((l) => /^FAIL\b/.test(l));
  const tail = all.slice(-40).join('\n');
  const lines = [
    `템플릿이 불러오는 분석 SDK 가 ${state.served} 입니다(마지막으로 시험한 버전 ${state.tested}, 본사 문서 최신 ${state.docs || '알 수 없음'}).`,
    '',
    ok
      ? `템플릿 시험(\`tests/browser-harness.js\`)이 모두 통과했습니다. \`tests/sdk-tested.json\` 을 ${state.served} 로 바꾸면 이 점검이 다음 버전까지 조용해집니다.`
      : '템플릿 시험이 실패했습니다. 아래 로그를 보고 바로 확인해 주세요. 급히 이전 버전으로 돌려야 하면 그 버전 파일을 회사 서버 `https://sdk.apps.thinkingai.io/web/` 아래에 올리고, 초기화 태그의 [📦 SDK CDN URL] 칸을 그 주소로 바꾸면 됩니다(이 주소는 템플릿 권한 안이라 템플릿을 고치지 않아도 됩니다). jsdelivr 주소는 템플릿에 고정한 주소 말고는 권한 밖이라 쓸 수 없습니다.',
    '',
    ...(failed.length ? ['실패한 시험', '```', ...failed, '```', ''] : []),
    '로그 끝',
    '```',
    tail,
    '```',
  ];
  return { title: `분석 SDK ${state.served} ${ok ? '로 템플릿 시험 통과' : '에서 템플릿 시험 실패'}`, body: lines.join('\n') };
}

function writeFindings(dir, findings) {
  fs.mkdirSync(dir, { recursive: true });
  let n = fs.readdirSync(dir).filter((f) => f.endsWith('.title')).length;
  for (const f of findings) {
    n++;
    fs.writeFileSync(path.join(dir, `${n}.title`), f.title);
    fs.writeFileSync(path.join(dir, `${n}.md`), f.body);
    fs.writeFileSync(path.join(dir, `${n}.dedupe`), f.dedupe || 'all');
  }
}

async function fetchRetry(url, opts = {}, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
      if (r.ok) return r;
      last = new Error(`${url} → ${r.status}`);
    } catch (e) { last = e; }
    await new Promise((res) => setTimeout(res, 3000 * (i + 1)));
  }
  throw last;
}

async function servedVersion(sdkUrl) {
  const pinned = /@(\d+(?:\.\d+)+)/.exec(sdkUrl || '');
  if (pinned) return { version: pinned[1] };
  try {
    const r = await fetchRetry(sdkUrl, { method: 'HEAD' });
    return { version: r.headers.get('x-jsd-version') || null };
  } catch (e) {
    console.error('분석 SDK 주소 실패: ' + e.message);
    return { version: null, error: e.message };
  }
}

async function docVersion() {
  try {
    const r = await fetchRetry(DOCS_MD + SDKS.analytics.doc + '.md');
    return parseDocVersion(await r.text());
  } catch (e) {
    console.error(`분석 SDK 문서 실패: ${e.message}`);
    return { error: e.message };
  }
}

async function npmVersion(key) {
  try {
    const r = await fetchRetry(NPM_LATEST + SDKS[key].npm + '/latest');
    return parseNpmLatest(await r.json());
  } catch (e) {
    console.error(`npm ${key} 실패: ${e.message}`);
    return { error: e.message };
  }
}

async function check(outDir) {
  const tpl = fs.readFileSync(path.join(__dirname, '..', 'template.tpl'), 'utf8');
  const v = parseTemplateVersions(tpl);
  const tested = JSON.parse(fs.readFileSync(TESTED_FILE, 'utf8'))['thinkingdata-browser'];
  const latest = { analytics: await docVersion() };
  for (const k of MODULE_KEYS) latest[k] = await npmVersion(k);
  const sv = await servedVersion(v.sdkUrl);
  const served = sv.version;
  const a = { ...analyticsState(served, tested), docs: latest.analytics ? latest.analytics.version : null };
  const findings = moduleFindings(v.modules, latest);
  const unknown = analyticsUnknownFinding(served, sv.error);
  if (unknown) findings.push(unknown);
  const docsUnknown = analyticsDocsUnknownFinding(latest.analytics);
  if (docsUnknown) findings.push(docsUnknown);
  const newer = analyticsNewVersionFinding(a);
  if (newer) findings.push(newer);
  writeFindings(outDir, findings);
  fs.writeFileSync(path.join(outDir, 'state.json'), JSON.stringify({ template: v, latest, analytics: a }, null, 2));
  console.error(JSON.stringify({ template: v.modules, latest, analytics: a, findings: findings.map((f) => f.title) }, null, 2));
  console.log(`analytics_changed=${a.changed}`);
  console.log(`analytics_served=${served || ''}`);
  console.log(`findings=${findings.length}`);
}

function analytics(exitCode, logFile, outDir) {
  const state = JSON.parse(fs.readFileSync(path.join(outDir, 'state.json'), 'utf8')).analytics;
  if (!state.changed && String(exitCode) === '0') return;
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '(로그 없음)';
  writeFindings(outDir, [analyticsFinding(state, exitCode, log)]);
}

module.exports = { compareVersions, parseDocVersion, parseNpmLatest, parseTemplateVersions, moduleFindings, analyticsState, analyticsNewVersionFinding, analyticsDocsUnknownFinding, analyticsUnknownFinding, analyticsFinding, writeFindings };

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'check') {
    check(args[0] || 'sdk-watch-out').catch((e) => { console.error(e); process.exit(1); });
  } else if (cmd === 'analytics') {
    analytics(args[0], args[1], args[2] || 'sdk-watch-out');
  } else {
    console.error('쓰는 법: node tests/sdk-watch.js check [출력 폴더] | analytics <종료 코드> <로그> [출력 폴더]');
    process.exit(2);
  }
}
