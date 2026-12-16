// Expo config plugin: when MAGLEV_APP_VARIANT=jetson at prebuild time, install as
// com.maglev.jetson ("Maglev Jetson") so this personal fork lives side-by-side with
// official com.maglev without colliding on package ID, deep-link scheme, or listen port.
const MARKER = 'maglev-jetson-build';
const SUFFIX = '.jetson';
const NAME = 'Maglev Jetson';
const LISTEN_PORT = 6883;

const GRADLE_BLOCK = `
// ${MARKER}
android {
    defaultConfig {
        applicationIdSuffix "${SUFFIX}"
    }
}
`;

function isJetsonBuild(env = process.env) {
  return String(env.MAGLEV_APP_VARIANT || '').trim().toLowerCase() === 'jetson';
}

function applyJetsonSuffix(src) {
  if (src.includes(MARKER)) return src;
  if (!/^android\s*\{/m.test(src)) {
    throw new Error('withJetsonBuild: could not find `android {` block in app/build.gradle');
  }
  return (src.endsWith('\n') ? src : src + '\n') + GRADLE_BLOCK;
}

function withJetsonBuild(config) {
  if (!isJetsonBuild()) return config;
  const { withAppBuildGradle } = require('expo/config-plugins');
  config.name = NAME;
  config.scheme = 'maglev-jetson';
  config.extra = { ...(config.extra || {}), defaultListenPort: LISTEN_PORT };

  const buildNum = parseInt(String(process.env.JETSON_BUILD_NUMBER || '0'), 10);
  if (Number.isFinite(buildNum) && buildNum > 0 && config.android && typeof config.android.versionCode === 'number') {
    config.android.versionCode += Math.min(buildNum, 99);
    config.version = `${config.version}-jetson.${buildNum}`;
  } else {
    config.version = `${config.version}-jetson`;
  }

  return withAppBuildGradle(config, (c) => {
    c.modResults.contents = applyJetsonSuffix(c.modResults.contents);
    return c;
  });
}

module.exports = withJetsonBuild;
module.exports.isJetsonBuild = isJetsonBuild;
module.exports.applyJetsonSuffix = applyJetsonSuffix;
