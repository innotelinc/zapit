#!/usr/bin/env node
/**
 * Applies ZAPIT's own settings to a freshly generated Capacitor iOS project.
 *
 * `npx cap add ios` scaffolds Apple's defaults, and `cap add` only runs once per
 * platform: a light launch screen, no App Store category, no privacy manifest,
 * an armv7 requirement left over from a template that predates arm64-only
 * devices. This turns that scaffold into the ZAPIT app, in place.
 *
 * It is a bootstrap step, not part of every build — once the project is in the
 * repository, `ios/` is the source of truth and this file is history. Every
 * anchor is asserted, so a Capacitor template that moves fails here instead of
 * quietly shipping an app with a white launch screen.
 *
 *     npx cap add ios && node ios-overrides.mjs
 */
import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP = path.join(HERE, 'ios', 'App', 'App')
const PBX = path.join(HERE, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj')

// ZAPIT's background, #0b0d10 — the colour the web UI paints and the window has
// to agree with, or the strip the web view does not cover shows white.
const BG_RGB = 'red="0.043137254901960784" green="0.050980392156862744" blue="0.062745098039215685"'

function replaceOnce(source, from, to, label) {
  const count = source.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected 1 occurrence, found ${count}`)
  return source.replace(from, to)
}

const LAUNCH_SCREEN = `<?xml version="1.0" encoding="UTF-8"?>
<document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0" toolsVersion="17132" targetRuntime="iOS.CocoaTouch" propertyAccessControl="none" useAutolayout="YES" launchScreen="YES" useTraitCollections="YES" useSafeAreas="YES" colorMatched="YES" initialViewController="01J-lp-oVM">
    <device id="retina4_7" orientation="portrait" appearance="dark"/>
    <dependencies>
        <deployment identifier="iOS"/>
        <plugIn identifier="com.apple.InterfaceBuilder.IBCocoaTouchPlugin" version="17105"/>
        <capability name="documents saved in the Xcode 8 format" minToolsVersion="8.0"/>
    </dependencies>
    <scenes>
        <!--View Controller-->
        <scene sceneID="EHf-IW-A2E">
            <objects>
                <viewController id="01J-lp-oVM" sceneMemberID="viewController">
                    <view key="view" contentMode="scaleToFill" id="snD-IY-ifK">
                        <rect key="frame" x="0.0" y="0.0" width="375" height="667"/>
                        <autoresizingMask key="autoresizingMask" widthSizable="YES" heightSizable="YES"/>
                        <color key="backgroundColor" ${BG_RGB} alpha="1" colorSpace="custom" customColorSpace="sRGB"/>
                    </view>
                </viewController>
                <placeholder placeholderIdentifier="IBFirstResponder" id="iYj-Kq-Ea1" userLabel="First Responder" sceneMemberID="firstResponder"/>
            </objects>
            <point key="canvasLocation" x="53" y="375"/>
        </scene>
    </scenes>
</document>
`

const PRIVACY_MANIFEST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<!-- ZAPIT collects nothing and tracks nothing: no account, no analytics, and
	     files go device to device. This mirrors the App Privacy answers in the
	     store listing — Data Not Collected. -->
	<key>NSPrivacyTracking</key>
	<false/>
	<key>NSPrivacyTrackingDomains</key>
	<array/>
	<key>NSPrivacyCollectedDataTypes</key>
	<array/>
	<!-- Capacitor's WebView bridge keeps its preferences in UserDefaults and reads
	     container file timestamps for cache validation. Both are local to the app,
	     which is what these reasons assert. -->
	<key>NSPrivacyAccessedAPITypes</key>
	<array>
		<dict>
			<key>NSPrivacyAccessedAPIType</key>
			<string>NSPrivacyAccessedAPICategoryUserDefaults</string>
			<key>NSPrivacyAccessedAPITypeReasons</key>
			<array>
				<string>CA92.1</string>
			</array>
		</dict>
		<dict>
			<key>NSPrivacyAccessedAPIType</key>
			<string>NSPrivacyAccessedAPICategoryFileTimestamp</string>
			<key>NSPrivacyAccessedAPITypeReasons</key>
			<array>
				<string>C617.1</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
`

async function main() {
  // --- deployment target: 15.0 across the project and the Pods spec -------------
  let pbx = await readFile(PBX, 'utf8')
  const targets = pbx.split('IPHONEOS_DEPLOYMENT_TARGET = 14.0;').length - 1
  if (targets < 1) throw new Error('pbxproj: no IPHONEOS_DEPLOYMENT_TARGET = 14.0 to raise')
  pbx = pbx.split('IPHONEOS_DEPLOYMENT_TARGET = 14.0;').join('IPHONEOS_DEPLOYMENT_TARGET = 15.0;')

  let podfile = await readFile(path.join(HERE, 'ios', 'App', 'Podfile'), 'utf8')
  podfile = replaceOnce(podfile, "platform :ios, '14.0'", "platform :ios, '15.0'", 'Podfile platform')

  // --- Info.plist: export compliance, store category, arm64 only ---------------
  let plist = await readFile(path.join(APP, 'Info.plist'), 'utf8')
  plist = replaceOnce(
    plist,
    '\t<key>CFBundleDevelopmentRegion</key>\n\t<string>en</string>\n',
    '\t<key>CFBundleDevelopmentRegion</key>\n\t<string>en</string>\n' +
      '\t<key>ITSAppUsesNonExemptEncryption</key>\n\t<false/>\n' +
      '\t<key>LSApplicationCategoryType</key>\n\t<string>public.app-category.utilities</string>\n',
    'Info.plist: CFBundleDevelopmentRegion'
  )
  plist = replaceOnce(plist, '\t\t<string>armv7</string>', '\t\t<string>arm64</string>', 'Info.plist: device capability')

  // --- AppDelegate: the window is the app's own colour -------------------------
  let delegate = await readFile(path.join(APP, 'AppDelegate.swift'), 'utf8')
  delegate = replaceOnce(
    delegate,
    '        // Override point for customization after application launch.\n        return true',
    '        // The shell is dark (#0b0d10) and there is no light mode to agree with.\n' +
      "        // Whatever the web view does not cover — the strip under it, or the\n" +
      "        // moment before its first paint — is the window's colour, and the\n" +
      '        // window default is white.\n' +
      '        let surface = UIColor(red: 11.0 / 255.0, green: 13.0 / 255.0, blue: 16.0 / 255.0, alpha: 1)\n' +
      '        window?.backgroundColor = surface\n' +
      '        window?.rootViewController?.view.backgroundColor = surface\n' +
      '        return true',
    'AppDelegate: didFinishLaunching'
  )

  // --- launch screen: the app's colour, no Capacitor splash artwork -----------
  await writeFile(path.join(APP, 'Base.lproj', 'LaunchScreen.storyboard'), LAUNCH_SCREEN)
  await rm(path.join(APP, 'Assets.xcassets', 'Splash.imageset'), { recursive: true, force: true })

  // --- privacy manifest, registered as a bundle resource ----------------------
  await writeFile(path.join(APP, 'PrivacyInfo.xcprivacy'), PRIVACY_MANIFEST)

  const ID = 'B4D0C0DE1F00000000000001' // stable, so re-running cannot add a second copy
  pbx = replaceOnce(
    pbx,
    '/* End PBXBuildFile section */',
    `\t\t${ID} /* PrivacyInfo.xcprivacy in Resources */ = {isa = PBXBuildFile; fileRef = ${ID.slice(0, -1)}0 /* PrivacyInfo.xcprivacy */; };\n/* End PBXBuildFile section */`,
    'pbxproj: PBXBuildFile'
  )
  pbx = replaceOnce(
    pbx,
    '/* End PBXFileReference section */',
    `\t\t${ID.slice(0, -1)}0 /* PrivacyInfo.xcprivacy */ = {isa = PBXFileReference; lastKnownFileType = text.xml; path = PrivacyInfo.xcprivacy; sourceTree = "<group>"; };\n/* End PBXFileReference section */`,
    'pbxproj: PBXFileReference'
  )
  pbx = replaceOnce(
    pbx,
    '\t\t\t\t504EC3131FED79650016851F /* Info.plist */,\n',
    '\t\t\t\t504EC3131FED79650016851F /* Info.plist */,\n' + `\t\t\t\t${ID.slice(0, -1)}0 /* PrivacyInfo.xcprivacy */,\n`,
    'pbxproj: App group'
  )
  pbx = replaceOnce(
    pbx,
    '\t\t\t\t504EC3121FED79650016851F /* LaunchScreen.storyboard in Resources */,\n',
    '\t\t\t\t504EC3121FED79650016851F /* LaunchScreen.storyboard in Resources */,\n' + `\t\t\t\t${ID} /* PrivacyInfo.xcprivacy in Resources */,\n`,
    'pbxproj: Resources phase'
  )

  await writeFile(PBX, pbx)
  await writeFile(path.join(HERE, 'ios', 'App', 'Podfile'), podfile)
  await writeFile(path.join(APP, 'Info.plist'), plist)
  await writeFile(path.join(APP, 'AppDelegate.swift'), delegate)

  console.log('zapit-ios ▸ iOS project set to ZAPIT: iOS 15, arm64, utilities, dark launch screen, privacy manifest')
}

main().catch((err) => {
  console.error(`zapit-ios ▸ ${err.message}`)
  process.exit(1)
})
