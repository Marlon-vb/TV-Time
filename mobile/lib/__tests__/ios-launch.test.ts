import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const mobileRoot = path.resolve(__dirname, "../..");

function read(rel: string): string {
  return readFileSync(path.join(mobileRoot, rel), "utf8");
}

describe("iOS release launch", () => {
  it("ships one marketing version across app.json, Info.plist, and Xcode", () => {
    const app = JSON.parse(read("app.json")) as { expo: { version: string } };
    const version = app.expo.version;
    expect(version).toBe("1.3.0");
    expect(read("ios/TVTime/Info.plist")).toContain(
      `<key>CFBundleShortVersionString</key>\n    <string>${version}</string>`
    );
    const marks = read("ios/TVTime.xcodeproj/project.pbxproj").match(
      /MARKETING_VERSION = [^;]+;/g
    );
    expect(marks).not.toBeNull();
    for (const mark of marks ?? []) {
      expect(mark).toBe(`MARKETING_VERSION = ${version};`);
    }
  });

  it("adopts the UIScene lifecycle the iOS 27 SDK requires", () => {
    const plist = read("ios/TVTime/Info.plist");
    const appDelegate = read("ios/TVTime/AppDelegate.swift");

    expect(plist).toContain("<key>UIApplicationSceneManifest</key>");
    expect(plist).toContain(
      "<string>$(PRODUCT_MODULE_NAME).SceneDelegate</string>"
    );
    expect(plist).not.toContain("<key>UIApplicationSupportsMultipleScenes</key>\n      <true/>");

    // The window has to belong to the connecting scene. Creating it in
    // didFinishLaunching is what iOS 27 traps on.
    expect(appDelegate).not.toContain("UIWindow(frame: UIScreen.main.bounds)");
    expect(appDelegate).toContain("class SceneDelegate: UIResponder, UIWindowSceneDelegate");
    expect(appDelegate).toContain("UIWindow(windowScene: windowScene)");
    expect(appDelegate).toContain('withModuleName: "main"');
  });

  it("embeds the JS bundle in Release and does not boot from Expo servers", () => {
    const appDelegate = read("ios/TVTime/AppDelegate.swift");
    const expoPlist = read("ios/TVTime/Supporting/Expo.plist");
    const pkg = JSON.parse(read("package.json")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const pbx = read("ios/TVTime.xcodeproj/project.pbxproj");
    const bundlePhase = pbx
      .slice(pbx.indexOf("shellScript = "), pbx.indexOf(";\n", pbx.indexOf("shellScript = ")))
      .replace(/\\n/g, "\n")
      .replace(/\\"/g, '"');

    expect(appDelegate).toContain(
      'return Bundle.main.url(forResource: "main", withExtension: "jsbundle")'
    );
    expect(expoPlist).toContain("<key>EXUpdatesEnabled</key>\n    <false/>");
    expect(pkg.dependencies["expo-updates"]).toBeUndefined();
    expect(pkg.dependencies["expo-dev-client"]).toBeUndefined();
    expect(pkg.devDependencies["expo-updates"]).toBeUndefined();
    expect(pkg.devDependencies["expo-dev-client"]).toBeUndefined();
    // Release must not skip the embed step. Debug is the only configuration
    // that sets SKIP_BUNDLING.
    expect(bundlePhase).toContain('if [[ "$CONFIGURATION" = *Debug* ]]; then');
    expect(bundlePhase).toContain("export SKIP_BUNDLING=1");
    expect(bundlePhase).toContain('export BUNDLE_COMMAND="export:embed"');
    expect(bundlePhase).not.toMatch(/CONFIGURATION" = \*Release\*/);
  });
});
