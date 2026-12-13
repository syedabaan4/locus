const { withProjectBuildGradle } = require("expo/config-plugins");

// Windows caps paths at 260 characters. Native builds (the app's codegen, Reanimated,
// Gesture Handler) write CMake objects under <module>/.cxx, and the object names embed
// the full source path, so under C:\Users\...\locus\mobile they pass that limit.
//
// Two changes keep them short on Windows:
// - each module's .cxx folder moves to %USERPROFILE%\.cxx\locus\<module>, which removes
//   the long project prefix from every object path;
// - CMAKE_OBJECT_PATH_MAX is set to 250 (CMake's Windows default, stated explicitly) so
//   CMake hashes any object path that would still be too long.
const MARKER = "locus-short-cmake-paths";

const GRADLE = `
// ${MARKER}: keep native build paths under the Windows 260-character limit
if (System.getProperty("os.name").toLowerCase().contains("windows")) {
  def cxxRoot = new File(System.getProperty("user.home"), ".cxx/locus")
  subprojects { sub ->
    def shorten = {
      sub.android.externalNativeBuild.cmake.buildStagingDirectory = new File(cxxRoot, sub.name)
      sub.android.defaultConfig.externalNativeBuild.cmake.arguments("-DCMAKE_OBJECT_PATH_MAX=250")
    }
    sub.plugins.withId("com.android.application", shorten)
    sub.plugins.withId("com.android.library", shorten)
  }
}
`;

module.exports = function withShortCmakePaths(config) {
  return withProjectBuildGradle(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (!src.includes(MARKER)) {
      // Must run before the React Native root plugin, which evaluates :app (and through
      // it the libraries) straight away; after that the staging folder can't change.
      const anchor = 'apply plugin: "expo-root-project"';
      cfg.modResults.contents = src.includes(anchor) ? src.replace(anchor, `${GRADLE.trim()}\n\n${anchor}`) : src + GRADLE;
    }
    return cfg;
  });
};
