# 실제 GTM 시험용 작은 템플릿(약 16KB)을 template.tpl 에서 뽑아 만든다.
# 쓰는 곳: template.tpl(154KB)은 GTM API 도구로 한 번에 넘기기 어려워, 모듈 코드만 담은 시험 템플릿을 시험 컨테이너에 올린다.
# 돌리기: python3 tests/gtm-live/make_probe.py template.tpl <출력 경로>.tpl
# 모듈 코드(loadModuleScript ~ changeIdentity)·상수·도우미·속성 변환·SDK 호출 함수는 원본 그대로 복사한다.
# 2026-12-20(v2.3.1): SDK 를 받는 동안의 호출 모으기(대기열 상수·함수)와 원본 initializeTE 도 복사한다.
#   tagType initFull = 원본 initializeTE, track·login = 원본과 같은 받는 중 확인 뒤 callTE 호출. live_queue.js 가 이것을 본다.
# 모듈 구간에서 새 GTM API·전역을 쓰면 아래 require·keep_globals·read_data_layer 에도 넣어야 한다(빠지면 실제 GTM 에서 권한 오류).
import json, sys
src = open(sys.argv[1], encoding='utf-8').read()
out = sys.argv[2]

def section(name, nxt):
    return src.split('___%s___\n' % name)[1].split('\n\n\n___%s___' % nxt)[0]

js = section('SANDBOXED_JS_FOR_WEB_TEMPLATE', 'WEB_PERMISSIONS')
def between(a, b):
    i = js.index(a); j = js.index(b, i)
    return js[i:j]

consts = between("const STORAGE_PREFIX = 'te_';", "const INSTANCES_STORAGE_KEY")
consts += between("const PENDING_QUEUE_KEY", "\n// 운영·실험 모듈:")
consts += between("const REMOTE_CONFIG_URL", "// =============================================================================\n// 헬퍼 함수들")
helpers = between("const enableLogging = data.enableLogging;", "function success(message) {") 
helpers += between("function success(message) {", "\n}\n") + "\n}\n"
modules = between("// 모듈 SDK 는 분석 SDK 를", "// =============================================================================\n// 이벤트 전송 실행")
assert all(f in modules for f in ('function initializeModules', 'function executeExperimentTag', 'function executeStrategyTag', 'function changeIdentity'))
convert = between("// 데이터 정규화 및 변환 함수들", "// =============================================================================\n// SDK 상태 확인 함수들")
callers = between("// Thinking Engine 인스턴스 호출 함수들", "// =============================================================================\n// 단순화된 인스턴스 확인")
queue = between("// SDK 를 받는 동안의 호출 모으기", "// =============================================================================\n// Thinking Engine 인스턴스 호출 함수들")
init_full = between("function isInstanceInitialized", "/**\n * 페이지 SDK(window.thinkingdata)에")
assert 'queueCalls' in callers and 'function flushPendingCalls' in queue and 'flushPendingCalls(instanceName)' in init_full
sub_consts = between("const SUB_INSTANCE_NAME", "const SUB_INSTANCE_APPID_PATH")

probe_js = """const injectScript = require('injectScript');
const callInWindow = require('callInWindow');
const copyFromWindow = require('copyFromWindow');
const setInWindow = require('setInWindow');
const logToConsole = require('logToConsole');
const templateStorage = require('templateStorage');
const createQueue = require('createQueue');
const copyFromDataLayer = require('copyFromDataLayer');
const makeNumber = require('makeNumber');
const JSON = require('JSON');
const queryPermission = require('queryPermission');
const callLater = require('callLater');
const getTimestampMillis = require('getTimestampMillis');

const INSTANCE_NAME_DEFAULT = 'ta';
const SDK_URL_DEFAULT = 'https://cdn.jsdelivr.net/npm/thinkingdata-browser@2.7.2/thinkingdata.umd.min.js';
const SDK_URL_LEGACY = 'https://cdn.jsdelivr.net/npm/thinkingdata-browser';
const SERVER_URL_DEFAULT = 'https://receiver.test.invalid/sync_js';
const LOG_PREFIX = '[TE module probe] ';
""" + sub_consts + consts + helpers + "\n// " + convert + "\n// " + queue + "\n// " + callers + "\n" + init_full + "\n" + modules + """
// ---- 시험용 init: 분석 SDK init 뒤 원본과 같은 initializeModules 를 부른다 ----
function probeInit() {
  const done = function(message) {
    createQueue('dataLayer')({event: 'te_probe_init_done'});
    success(message);
  };
  if (templateStorage.getItem('te_probe_analytics') === 'true') {
    initializeModules(function() { done('Instance already initialized'); });
    return;
  }
  injectScript(SDK_URL_DEFAULT, function() {
    callInWindow('thinkingdata.init', {appId: data.appId, serverUrl: data.serverUrl || SERVER_URL_DEFAULT, showLog: !!data.enableSdkLogging});
    templateStorage.setItem('te_probe_analytics', 'true');
    initializeModules(function() { done('Initialization completed successfully'); });
  }, function() {
    fail('Failed to load SDK');
  });
}

if (data.tagType === 'init') {
  probeInit();
} else if (data.tagType === 'initFull') {
  initializeTE();
} else if (data.tagType === 'strategyReceipt' || data.tagType === 'strategyClientParams') {
  executeStrategyTag();
} else if (data.tagType === 'login' || data.tagType === 'track') {
  // 원본 메인 실행과 같은 순서: 받는 중이면 모으고, SDK 가 없으면 실패
  if (copyFromWindow(SDK_LOADING_KEY) === true) {
    queueCalls = true;
  }
  if (!queueCalls && !copyFromWindow('ta') && !copyFromWindow('thinkingdata') && copyFromWindow('te_sdk_ready') !== true) {
    fail('SDK not found. Please ensure initialization tag runs first.');
  } else if (data.tagType === 'login') {
    changeIdentity(function() {
      callTE1('login', data.accountId);
    });
  } else {
    callTE2('track', data.trackEventName, convertPropertiesToObject(data.trackEventProperties));
  }
} else {
  executeExperimentTag();
}
"""

params_all = json.loads(section('TEMPLATE_PARAMETERS', 'SANDBOXED_JS_FOR_WEB_TEMPLATE'))
want = ['appId', 'serverUrl', 'enableExperiment', 'experimentAutoExposure', 'enableStrategy', 'strategyDebugMode',
        'enableSdkLogging', 'enableLogging', 'experimentKeys', 'experimentEventName', 'exposureFeatureKey',
        'trackEventName', 'trackEventProperties', 'clientParams', 'accountId', 'instanceNameOther']
found = {}
def walk(lst):
    for p in lst:
        if p.get('name') in want and p.get('type') != 'GROUP':
            # 표시 조건을 빼므로 입력 검사(필수 등)도 뺀다. 남기면 다른 태그 타입 저장이 막힌다
            q = {k: v for k, v in p.items() if k not in ('help', 'enablingConditions', 'valueHint', 'valueValidators')}
            found[p['name']] = q
        for k in ('subParams',):
            if k in p: walk(p[k])
walk(params_all)
missing = [w for w in want if w not in found]
assert not missing, missing
params = [{"type": "SELECT", "name": "tagType", "displayName": "tagType", "macrosInSelect": False,
           "selectItems": [{"value": "init", "displayValue": "init"},
                           {"value": "experimentValue", "displayValue": "experimentValue"},
                           {"value": "experimentExposure", "displayValue": "experimentExposure"},
                           {"value": "strategyReceipt", "displayValue": "strategyReceipt"},
                           {"value": "strategyClientParams", "displayValue": "strategyClientParams"},
                           {"value": "login", "displayValue": "login"},
                           {"value": "initFull", "displayValue": "initFull"},
                           {"value": "track", "displayValue": "track"}],
           "simpleValueType": True, "defaultValue": "init"}] + [found[w] for w in want]

perms_all = json.loads(section('WEB_PERMISSIONS', 'TESTS'))
keep_globals = {'thinkingdata.init', 'thinkingdata.config.originalUrl', 'dataLayer', 'TDExperiment.init', 'te_experiment_module',
                'TDExperiment.getValueAsString', 'TDExperiment.getValueAsNumber', 'TDExperiment.getValueAsBoolean',
                'TDExperiment.getValueAsJson', 'TDExperiment.exposure', 'TDStrategy.init',
                'TDExperiment.fetch', 'TDStrategy.addClientParams', 'TDStrategy.removeClientParam', 'te_strategy_module',
                'ta', 'thinkingdata', 'ta.track', 'thinkingdata.track', 'ta.login', 'thinkingdata.login',
                'ta.getAccountId', 'ta.getDistinctId', 'thinkingdata.getAccountId', 'thinkingdata.getDistinctId',
                'te_sdk_ready', 'te_instance_name', 'te_sdk_loading', 'te_gtm_queue'}
perms = []
for p in perms_all:
    pid = p['instance']['key']['publicId']
    if pid == 'access_globals':
        items = p['instance']['param'][0]['value']['listItem']
        kept = [it for it in items if it['mapValue'][0]['string'] in keep_globals]
        assert len(kept) == len(keep_globals), [it['mapValue'][0]['string'] for it in kept]
        p = json.loads(json.dumps(p)); p['instance']['param'][0]['value']['listItem'] = kept
        perms.append(p)
    elif pid == 'read_data_layer':
        p = json.loads(json.dumps(p))
        kp = [x for x in p['instance']['param'] if x['key'] == 'keyPatterns'][0]
        kp['value']['listItem'] = [it for it in kp['value']['listItem'] if it['string'] == 'te_strategy.opsProperties']
        assert len(kp['value']['listItem']) == 1
        perms.append(p)
    elif pid in ('logging', 'inject_script', 'access_template_storage'):
        perms.append(p)

info = {"type": "TAG", "id": "cvt_temp_public_id", "version": 1, "securityGroups": [],
        "displayName": "TE module probe (jinwoo test)", "brand": {"id": "brand_dummy", "displayName": ""},
        "description": "te_gtm_template 운영·실험 모듈 코드를 실제 GTM 에서 시험하는 임시 템플릿", "containerContexts": ["WEB"]}
tos = src.split('___INFO___')[0]
tpl = (tos + "___INFO___\n\n" + json.dumps(info, ensure_ascii=False, indent=1) + "\n\n\n___TEMPLATE_PARAMETERS___\n\n"
       + json.dumps(params, ensure_ascii=False) + "\n\n\n___SANDBOXED_JS_FOR_WEB_TEMPLATE___\n\n" + probe_js
       + "\n\n___WEB_PERMISSIONS___\n\n" + json.dumps(perms, ensure_ascii=False)
       + "\n\n\n___TESTS___\n\nscenarios: []\n\n\n___NOTES___\n\nCreated by jinwoo, 2026-12-19\n")
open(out, 'w', encoding='utf-8').write(tpl)
print(len(tpl.encode('utf-8')), 'bytes')
