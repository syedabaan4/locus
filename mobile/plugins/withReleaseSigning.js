const { withAppBuildGradle } = require("expo/config-plugins");

// Release signing and version code for self-updating APKs.
//
// Android installs an update only when it's signed with the same key as the installed app,
// so every release APK must be signed with the Locus release key. The key is read from
// Gradle properties (for example in %USERPROFILE%\.gradle\gradle.properties) or from
// environment variables (CI):
//
//   LOCUS_UPLOAD_STORE_FILE      absolute path to the .jks keystore
//   LOCUS_UPLOAD_STORE_PASSWORD
//   LOCUS_UPLOAD_KEY_ALIAS
//   LOCUS_UPLOAD_KEY_PASSWORD
//
// Without them, release builds fall back to the debug key (with a warning). Such an APK
// can't update an install signed with the release key.
//
// The version code comes from the app version (major * 10000 + minor * 100 + patch), so
// every release that bumps "version" in app.json also bumps the code Android compares.
const MARKER = "locus-release-signing";

const SIGNING = `
        // ${MARKER}
        release {
            def locusProp = { String name -> findProperty(name) ?: System.getenv(name) }
            def locusStore = locusProp('LOCUS_UPLOAD_STORE_FILE')
            if (locusStore) {
                storeFile file(locusStore)
                storePassword locusProp('LOCUS_UPLOAD_STORE_PASSWORD')
                keyAlias locusProp('LOCUS_UPLOAD_KEY_ALIAS')
                keyPassword locusProp('LOCUS_UPLOAD_KEY_PASSWORD')
            }
        }`;

const RELEASE_SIGNING_LINE = `            if (signingConfigs.release.storeFile != null) {
                signingConfig signingConfigs.release
            } else {
                logger.warn("Locus: LOCUS_UPLOAD_STORE_FILE is not set, so this release APK is signed with the debug key and can't update an installed release.")
                signingConfig signingConfigs.debug
            }`;

function versionCodeFor(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  if (!m) throw new Error(`withReleaseSigning: app version "${version}" is not MAJOR.MINOR.PATCH`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (minor > 99 || patch > 99) throw new Error(`withReleaseSigning: minor and patch must be under 100 (${version})`);
  return major * 10000 + minor * 100 + patch;
}

module.exports = function withReleaseSigning(config) {
  config.android = { ...config.android, versionCode: versionCodeFor(config.version) };

  return withAppBuildGradle(config, (cfg) => {
    let src = cfg.modResults.contents;
    if (src.includes(MARKER)) return cfg;

    const debugBlock = /(signingConfigs \{\s*\n\s*debug \{[^}]*\})/;
    if (!debugBlock.test(src)) throw new Error("withReleaseSigning: signingConfigs.debug not found in app/build.gradle");
    src = src.replace(debugBlock, `$1${SIGNING}`);

    const releaseType = /(buildTypes \{[\s\S]*?release \{[\s\S]*?)\n\s*signingConfig signingConfigs\.debug/;
    if (!releaseType.test(src)) throw new Error("withReleaseSigning: release buildType signingConfig not found");
    src = src.replace(releaseType, `$1\n${RELEASE_SIGNING_LINE}`);

    cfg.modResults.contents = src;
    return cfg;
  });
};
