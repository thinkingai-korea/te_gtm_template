# 🚀 ThinkingAI Agentic Engine Web SDK — All-in-One Google Tag Manager tag template for the Agentic Engine (formerly Thinking Engine) JavaScript SDK

[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
[![GTM Template Gallery](https://img.shields.io/badge/GTM-Template%20Gallery-4285f4.svg)](https://tagmanager.google.com/gallery/)

For teams that want to install the Thinking Engine (TE) JavaScript SDK and send events through Google Tag Manager, without editing site code.
Instead of separate initialization and event tags, one template covers SDK initialization and every tracking feature — you just pick a **tag type**. Field labels in the GTM UI are in Korean.

## ✨ Features
- **🚀 Initialization (`init`)**: App ID, server URL, SDK CDN URL, instance name (default `ta`), debug logging, remote config fetch toggle (`disableRConfig`), disabling selected preset properties
- **🤖 Auto-collection** (init tag): `ta_page_show` / `ta_page_hide`, `ta_pageview` (SDK v2.4.0+), `ta_page_click` (SDK v2.5.0+). `ta_pageview` / `ta_page_click` are **off by default** (opt-in) to avoid unexpected data volume. Optional static common properties for all auto-collected events.
- **📊 Events**: `track`, `pageview` (sends `ta_pageview` manually), `trackFirst`, `trackUpdate`, `trackOverwrite`, `timeEvent`
- **🖱️ Clicks & SPA** *(new in v2.1.0)*: `trackLink` (click listeners by tag / class / id), `autoTrackSinglePage` (sends `ta_pageview` with the current page's properties on SPA route changes, via the SDK's `quick('autoTrack')`)
- **👤 Users**: `login`, `logout`, `setDistinctId`; user properties `userSet`, `userSetOnce`, `userAdd`, `userUnset`, `userDel` (unsets several properties: one `userUnset` per name), `userDelete` (deletes the user), `userAppend`, `userUniqAppend`
- **🌍 Properties**: `setSuperProperties`, `unsetSuperProperties` (one `unsetSuperProperty` per name), `clearSuperProperties`, `setPageProperty`
- **🔢 Keep raw values** *(new in v2.2.0)*: global setting to send property values with the variable's own type (no string-to-number conversion), off by default
- **🧩 Engage & experiment modules** *(new in v2.3.0)*: opt-in in the init tag. Loads the AE web SDKs for remote config, client-triggered engage tasks (`TDStrategy`) and A/B experiments (`TDExperiment`, AE 6.1+) and bridges them to the dataLayer. New tag types: experiment values → dataLayer, experiment exposure, engage receipt event (delivery funnel), engage client params
- **🎨 UX**: emoji-coded categories, collapsible groups, field hints with examples, input validation

## 📌 Status
- Stable. Template version **2.4.0** (see [metadata.yaml](metadata.yaml) change notes).
- Last commit: 2026-12-28.
- Compatible with Thinking Engine JavaScript SDK `thinkingdata-browser` v2.x (`ta_pageview` requires v2.4.0+, `ta_page_click` requires v2.5.0+).

## 🛠️ Quick Start
No build step — `template.tpl` itself is the deliverable. Browser tests: `tests/browser-harness.js` (how to run: file header).

1. **Import the template** — GTM → **Templates** → **Tag Templates** → **New** → **Import** → select `template.tpl` → **Save**.
2. **Create the initialization tag** — new tag with the imported template (shown in GTM as **ThinkingAI Agentic Engine Web SDK**), tag type **🚀 초기화 (init)**:
   - **App ID** (required): the project's `APP_ID` (not the numeric project ID). Console: settings (gear icon, top right) → 프로젝트 관리 → 연동 설정
   - **Server URL** (required): the project's data receiving URL, on the same page under 데이터 수집 주소 (use the public address). The default is one specific receiver, so change it if your project's address is different. A trailing `/sync_js` is optional: the SDK keeps only the scheme and host and adds the path itself
   - **Instance Name**: SDK instance name (default `ta`)
   - Trigger: **Initialization - All Pages** → **Save** (it fires before the All Pages, DOM Ready and Window Loaded triggers, so tracking tags on those triggers find the SDK loading or ready)
3. **Create event tags** — pick a tag type (`track`, `login`, `userSet`, …), fill in its parameters, set triggers.
4. **Verify & publish** — GTM **Preview** mode + SDK debug logging, check data arrives in the Thinking Engine dashboard, then **Submit**.

## 🗂️ Structure
```
template.tpl    # the GTM template (TERMS_OF_SERVICE, INFO, TEMPLATE_PARAMETERS, SANDBOXED_JS, WEB_PERMISSIONS, TESTS)
metadata.yaml   # Template Gallery metadata and per-version change notes
README.md
LICENSE         # Apache 2.0
tests/
  browser-harness.js   # runs the template's sandboxed code in headless Chrome with mocked GTM APIs (how to run: file header)
  gtm-live/            # builds a small probe template from the module code and checks it in a published test container
  sdk-watch.js         # daily SDK version check (run by .github/workflows/sdk-watch.yml); sdk-tested.json = last tested analytics SDK
```

## ⚙️ Configuration
No environment variables. App ID, server URL and all other options are entered in the GTM tag fields.
New SDK methods must be registered in the template's `WEB_PERMISSIONS` before they can be called.

## 📖 Details

### Configuration examples
```
Tag Type: 📊 기본 이벤트 전송 (track)
Event Name: button_click
Event Properties:  button_id: "cta_button", page_section: "header"

Tag Type: 👤 로그인 (login)
Account ID: {{User ID Variable}}

Tag Type: ⚙️ 유저 속성 설정 (userSet)
User Properties:   membership_level: "premium", preferred_language: "ko"

Tag Type: 🌍 공통 속성 설정 (setSuperProperties)
Global Properties: app_version: "2.1.0", platform: "web"

Tag Type: 🌍 페이지 공통 속성 설정 (setPageProperty)
Page Properties:   page_category: "product", content_type: "detail"
```

### First-time events (`trackFirst`)
Prevent duplicate tracking of one-time actions:
```
Tag Type: 📊 최초 이벤트 (trackFirst)
Event Name: app_install
First Check ID: {{User ID}} (optional)
```

### Duration (`timeEvent` → `track`)
```
1. Tag Type: 📊 이벤트 시간측정 (timeEvent)   Event Name: video_play
2. Tag Type: 📊 기본 이벤트 전송 (track)       Event Name: video_play   (duration is added automatically)
```

### Element clicks (`trackLink`)
```
Tag Type: 🖱️ 요소 클릭 추적 (trackLink)
Event Name: link_click
Element Rules:  tag: a / tag: button / class: cta-button
Event Properties:  section: "header"
```
> Listeners are attached only to elements present when the tag fires. For elements created later (e.g. after route changes), fire `trackLink` again.

### SPA page views
- `autoTrackSinglePage` tag type (📄 단일 페이지 조회 보내기): fire it on a **History Change** trigger. Don't use it together with the init tag's `ta_pageview` auto-collection, which already sends a page view on route changes (you would count each page twice).
- Or enable auto-collection in the init tag's **🤖 자동 수집 설정** group:
```
☑ 📄 ta_pageview   (SDK v2.4.0+)
☑ 🖱️ ta_page_click (SDK v2.5.0+)
🔧 Common properties: source = {{Traffic Source}}
```

### Engage & experiment modules (v2.3.0)
Turn them on in the init tag's **🧩 운영·실험 모듈 (AE)** group. After the analytics SDK is initialized, the tag loads these files in order. They are the official npm packages on jsdelivr, pinned to an exact version and file (v2.4.0+):

| Module | File |
|---|---|
| Remote config (always, when any module is on) | `https://cdn.jsdelivr.net/npm/thinkingdata-rcc@1.3.5/web/index.umd.js` |
| A/B experiments | `https://cdn.jsdelivr.net/npm/thinkingdata-experiment@1.1.1/web/index.umd.js` |
| Popups for in-app messages (with engage) | `https://cdn.jsdelivr.net/npm/thinkingdata-content-ui@1.0.2/td-content-ui.umd.min.js` |
| Client-triggered engage tasks | `https://cdn.jsdelivr.net/npm/thinkingdata-strategy@1.5.3/web/index.umd.js` |

The modules attach to the analytics SDK the init tag created (`TDApp.init` is not used, so the analytics SDK is not initialized twice). They are not available with the sub-instance option. Each module is attached once per page: a later init tag can turn on a module an earlier init tag left off.

dataLayer events pushed by the template:

| Event | When | Data |
|---|---|---|
| `te_experiment_ready` | experiment values fetched | – |
| `te_experiment_error` | the server answered HTTP 200 with an error code, a module file failed to load (`code: module_load_failed`), or the user changed (login, logout, guest ID) while the first values were being fetched (`message: account changed`, v2.4.0+). Not sent on HTTP errors (4xx/5xx), 5xx error codes, network errors or ad blockers | `te_experiment_error.code`, `.message` |
| `te_experiment_value` (name configurable) | 🧪 실험 값 읽기 tag fired | `te_experiment.<feature key>` |
| `te_strategy_trigger` | an engage task on a 사용자 지정 편집 (custom) client channel was triggered. 기존 편집 channels (in-app messages) don't send it: the SDK shows them itself (v2.4.0+) (`te_strategy` is cleared first, so keys from an earlier task don't remain) | `te_strategy` (`taskId`, `content`, `userParams`, `opsProperties`, …) |
| `te_module_error` | a module file failed to load | `te_module_error.module`, `.url` |

The events go to the default `dataLayer`. In a container with a renamed data layer, GTM triggers won't see them.

Experiment setup:
```
Init tag:    ☑ 🧪 A/B 실험 모듈 켜기   ☑ 값을 읽을 때 노출 이벤트 자동 전송
Tag:         🧪 실험 값 읽기 → dataLayer   (trigger: Custom Event te_experiment_ready + Page Path where the experiment is shown)
             button_color | 글자,  discount | 숫자
Variable:    Data Layer Variable  te_experiment.button_color
```
- Automatic exposure is on by default (same as the SDK): reading a value records the exposure, and the tag reads every feature in its table. Fire the tag only on pages where the experiment is shown, and put only features shown on the same screen in one tag. Otherwise visitors who never saw the variant are counted. To record exposure yourself, turn it off and fire **🧪 실험 노출 이벤트** when the variant is shown.
- Pick the value type that matches the feature's type in the experiment module. A mismatch can return the type's default (e.g. a number feature read as 글자 gives `""`).
- After a **👤 로그인**, **👤 로그아웃** or **👤 게스트 ID 설정** tag changes the user, the template calls `TDExperiment.fetch()` half a second later so values follow the new user. The remote config SDK refetches on its own, but the experiment SDK doesn't re-read those values, and a request made right after the login is dropped while the accounts are being switched. No event fires when the new values arrive: tags that read values later in the page, or on the next page, get them. Logging in again with the same account doesn't refetch. The remote config SDK sends at most three requests per minute, so if the user changes twice within a minute (e.g. guest ID, then login), values on that page can stay on the earlier user's; the next page gets the right ones.
- Values come from GTM, which loads after the page renders, so content may switch after first paint. Prefer experiments on elements shown later (popups, below-the-fold content). If you hide an element until the values arrive, show it on `te_experiment_ready` or `te_experiment_error` **and** after a time limit (e.g. 2 seconds): on HTTP errors, 5xx error codes, network errors or ad blockers, neither event fires.

Engage setup:
```
Init tag:    ☑ 📣 운영 클라이언트 트리거 켜기
             기존 편집 channel (in-app message): done, the SDK shows the popup and records it
             사용자 지정 편집 channel: add the popup and receipt tags below
Tag:         your popup tag (Custom HTML etc.)      trigger: Custom Event te_strategy_trigger   reads te_strategy.content
Tag:         📣 운영 도달 이벤트  이벤트 이름: ops_show    fire when the popup is shown   (실제 도달)
Tag:         📣 운영 도달 이벤트  이벤트 이름: ops_click   fire when its button is clicked (푸시 클릭)
Tag:         📣 운영 클라이언트 파라미터  vip_level = {{VIP level}}   any trigger, before or after the init tag
```
- **Client channels made with 기존 편집** (in-app messages, v2.4.0+): the engage SDK draws the popup itself, records that it was shown and which button was clicked, and handles the popup's don't-show-again-today option. No tag is needed and no `te_strategy_trigger` is sent. Until v2.3.2 these tasks came through `te_strategy_trigger` and nothing was drawn, so before updating, check whether a tag of yours renders `te_strategy.content.inAppMessage`: it no longer runs for these tasks. One popup shows at a time (the SDK's default `popupStrategy: 'single'`): if another is triggered while one is open, it is recorded as delivered but never shown.
- **Client channels made with 사용자 지정 편집**: the template only hands the task result to the dataLayer and rendering is up to your tag.
- If only the popup file fails to load, `te_module_error` (`module: TDContentUI`) is sent and 사용자 지정 편집 channels keep working. In-app messages triggered on that page are recorded as delivered but not shown.
- The engage SDK records the task as delivered once it hands the result to the template, even if no tag renders it.
- **Delivery funnel**: with 도달 퍼널 설정 on, 기존 편집 channels need no tag (the SDK records the popup and the button chosen in the channel). For 사용자 지정 편집 channels the funnel events must carry the task's `#ops_receipt_properties`. **📣 운영 도달 이벤트** uses the same event name and properties fields as **📊 기본 이벤트 전송**. It sends the event name you set (the one linked to the funnel step) with the `#ops_receipt_properties` of the last `te_strategy_trigger`, plus any extra properties. It fails if no task has been triggered on the page yet.
- **Client params** (`TDStrategy.addClientParams` / `removeClientParam`): values for the 클라이언트 조건 of client-triggered tasks. Names and types must match those registered in 운영 설정 → 클라이언트 파라미터. A row with an empty value cell removes that param. A row whose variable has no value yet (undefined) is skipped, so a value set on an earlier page stays. If a name appears twice, the last row wins. If the tag fires before the engage module is attached, the values are queued and applied when it attaches (same page). The SDK keeps them in browser storage until removed.
- **🧪 운영 테스트 발송 받기** receives test sends from the engage module (test device required). Turn it off before publishing.

Limits:
- Engage and experiment tags work only with the main instance. With **하위 인스턴스로 보내기** on, they fail instead of sending to another project.
- The module files are loaded from the URLs in the table above. To host them yourself, change the URL constants in the template code and the `inject_script` permission. If your site has a Content Security Policy, allow `cdn.jsdelivr.net` in `script-src`. In-app popups also add inline styles and load their images, so `style-src` needs `'unsafe-inline'` and `img-src` the image host; without the styles the popup appears unstyled in the page corner.
- Not supported by the template: `setCustomBucketId`, `customFetchParams` and other experiment SDK options beyond the ones in the init tag, and the engage SDK's `popupStrategy` (`queue`, `stack`).
- GTM limits the number of fields per template: it rejected this template at 105 fields (groups included) asking to remove 5, and accepted it at 100. The template is at 100, so a new field must replace or share an existing one.

### Best practices
- Deploy the initialization tag before any tracking tag, and use the **same instance name** in every tag.
- Fire the init tag on the **Initialization - All Pages** trigger. Tracking tags that fire while the init tag is still downloading the SDK are queued and sent in firing order once the SDK is initialized (v2.3.1+); they report success in Preview (debug log: `Queued until the SDK loads: <method>`). Queued events get the time they are sent, a few seconds after they fired. If the SDK fails to load, the queued calls are dropped.
- Event names: clear, lowercase with underscores (e.g. `button_click`).
- Global properties for app-wide context, page properties for page context, user properties for user attributes.
- Enable debug logging and test in Preview mode before publishing.

### Troubleshooting
- **"SDK not found"**: the tracking tag fired before the init tag started, or after the SDK failed to load. Fire the init tag on the Initialization trigger; instance names must match; check App ID and server URL. Tags that fire while the SDK is downloading are queued, not failed (v2.3.1+).
- **"SDK URL is not allowed by the template permissions"** (init tag fails): the template may only load the default SDK URL `https://cdn.jsdelivr.net/npm/thinkingdata-browser@2.7.2/thinkingdata.umd.min.js` (and files under `https://sdk.apps.thinkingai.io/web/`). Keep the default. Tags saved with the old default `https://cdn.jsdelivr.net/npm/thinkingdata-browser` load the pinned URL automatically (v2.3.2+).
- **Permission error on the instance name** (the init tag never finishes): the template's permissions allow only `ta` for the init tag, and `ta` or `thinkingdata` for other tags. Keep the default `ta`.
- **`te_experiment_ready` never fires**: the remote config request failed (HTTP error, network, ad blocker). See the time-limit advice above.
- **Events not appearing**: check the network tab for successful requests, check event naming, enable debug logging.
- **Validation errors**: read the field error message, fill required fields, check value formats.

## 📚 More
- [metadata.yaml](metadata.yaml) — version history (change notes)
- [Thinking Engine Documentation](https://docs.thinkingdata.cn/)
- [JavaScript SDK Reference](https://docs.thinkingdata.cn/ta-manual/latest/installation/client_sdk/js_sdk_installation/js_sdk_installation.html)
- [GTM Template Development Guide](https://developers.google.com/tag-platform/tag-manager/templates)

## 🤝 Contributing
Contributions are welcome! Please feel free to submit issues and enhancement requests.

## 📄 License
Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE).
