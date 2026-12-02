/**
 * 공유 확장을 "앱을 열지 않고 저장 + 완료 알림" 방식으로 바꾸는 config plugin.
 *
 * expo-sharing 플러그인이 iOS 확장 타깃(expo-sharing-extension)과 Xcode 프로젝트 등록을 만든다. 이 플러그인은 그 뒤
 * (finalized mod: 모든 dangerous·Xcode 프로젝트 mod 다음)에 확장 폴더의 파일 두 개만 바꾼다.
 *   - ShareIntoViewController.swift ← ShareCore.swift + ShareIntoViewController.swift (파일 하나로 합쳐 프로젝트 등록을 그대로 쓴다)
 *   - Info.plist ← 공유 키체인 서비스·설정 키·리마인드 후보 키, 카드 색(디자인 토큰과 같은 값, constants.json)
 * `npx expo prebuild --clean` 뒤에도 같은 결과가 나온다 (ios/ 는 git 비추적). 결정 근거: docs/product/background-share.md
 */
const fs = require('fs');
const path = require('path');
const { withFinalizedMod } = require('expo/config-plugins');
const plist = require('@expo/plist').default;

const constants = require('./constants.json');

const TARGET_NAME = 'expo-sharing-extension';

/** 두 Swift 파일의 import 를 맨 위로 모아 하나로 합친다 */
function combineSwift(sources) {
  const imports = new Set();
  const bodies = sources.map((src) =>
    src
      .split('\n')
      .filter((line) => {
        const m = /^import\s+\w+\s*$/.exec(line.trim());
        if (m) imports.add(line.trim());
        return !m;
      })
      .join('\n'),
  );
  return [
    '// 이 파일은 plugins/share-extension/withBackgroundShare.js 가 prebuild 때 만든다. 직접 고치지 말고 원본을 고친다.',
    ...[...imports].sort(),
    '',
    ...bodies,
  ].join('\n');
}

function infoPlistKeys() {
  const keys = {
    LCKeychainService: constants.keychainService,
    LCConfigKey: constants.configKey,
    LCReminderKey: constants.reminderKey,
  };
  for (const scheme of ['light', 'dark']) {
    for (const [name, hex] of Object.entries(constants.colors[scheme])) {
      const cap = name[0].toUpperCase() + name.slice(1);
      keys[`LCColor${cap}${scheme === 'light' ? 'Light' : 'Dark'}`] = hex;
    }
  }
  return keys;
}

const withBackgroundShare = (config) =>
  withFinalizedMod(config, [
    'ios',
    (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME);
      if (!fs.existsSync(dir)) {
        throw new Error(`withBackgroundShare: ${dir} 가 없어요. app.json 에서 expo-sharing 의 ios.enabled 를 확인하세요.`);
      }
      const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
      fs.writeFileSync(
        path.join(dir, 'ShareIntoViewController.swift'),
        combineSwift([read('ShareIntoViewController.swift'), read('ShareCore.swift')]),
      );

      const infoPath = path.join(dir, 'Info.plist');
      const info = plist.parse(fs.readFileSync(infoPath, 'utf8'));
      if (info.AppGroupId !== constants.appGroupId) {
        throw new Error(
          `withBackgroundShare: 확장 App Group(${info.AppGroupId})이 constants.json(${constants.appGroupId})과 달라요.`,
        );
      }
      Object.assign(info, infoPlistKeys());
      fs.writeFileSync(infoPath, plist.build(info));
      return cfg;
    },
  ]);

module.exports = withBackgroundShare;
module.exports.combineSwift = combineSwift;
module.exports.infoPlistKeys = infoPlistKeys;
