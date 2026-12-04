QUIZNEST — HOW TO OPEN AND HOST

OPTION 1: OPEN ON YOUR COMPUTER WITHOUT A SERVER
1. Extract the ZIP to a normal folder.
2. Double-click QuizNest_Standalone.html in Chrome or Edge.
3. The standalone HTML includes styles, all questions, and the quiz code in one file.
4. For local quiz history, the browser must allow IndexedDB for file:// pages. If storage is blocked, use GitHub Pages or the local server option below.

OPTION 2: HOST ON GITHUB PAGES (RECOMMENDED)
1. Upload index.html, styles.css, app.js, question-bank.js, service-worker.js, privacy-policy.html, manifest.webmanifest and icon files at repository root. Keep the screenshots folder there too, so the manifest's desktop install previews load.
2. In GitHub Settings > Pages, deploy from the main branch / (root).
3. Open https://YOUR-USERNAME.github.io/YOUR-REPOSITORY/ and allow the site to finish loading.
4. If an older version appears, reload or clear the site's cached data.

OPTION 3: LOCAL WEB SERVER (IF FILE:// STORAGE FAILS)
1. Extract the ZIP to a folder.
2. In that folder, run: python -m http.server 8000
3. Open http://localhost:8000/ in Chrome or Edge.

IMPORTANT
- Opening index.html from *inside* a ZIP viewer can show unstyled text and 'Loading your quizzes...' because the browser cannot access its companion files. Extract ALL files before using index.html.
- Use QuizNest_Standalone.html to avoid this dependency when opening a file directly.
- Voice narration uses your browser's speech engine, so an installed voice and user interaction may be required.

VOICE NARRATION UPDATE
- Starting a quiz speaks the welcome greeting, the first question, and all four options.
- Each subsequent question speaks the question and all four options.
- The Listen control replays the full current question and four options.
- Playback uses the browser/device text-to-speech engine and requires audio permission/support as applicable.

GOOGLE PLAY RELEASE
1. Open the android folder in Android Studio. Keep it alongside the web files; Gradle packages them directly so gameplay works on first launch without internet. Use Android SDK 36 and a compatible Gradle JDK (JDK 21 recommended).
2. Run the app on an Android device. Test first launch in airplane mode, starting and resuming a quiz, finishing a quiz, reopening attempt history, and opening Privacy policy. Narration requires an installed offline English voice in Android text-to-speech settings.
3. Use Build > Generate Signed App Bundle or APK > Android App Bundle. Create or choose your upload key and select the release build. Keep the key and passwords backed up securely outside the project. The command `gradlew.bat :app:bundleRelease` by itself produces an unsigned bundle, not a Play upload.
4. Publish privacy-policy.html and styles.css to GitHub Pages with the other web files. Check that https://tanay-dwivedi40.github.io/QuizNest/privacy-policy.html opens while signed out. Confirm the publisher identity and privacy contact on that page match your Play Console listing; use a private support inbox if available. If you change the contact URL, update the matching external link in the Android activity.
5. In Google Play Console, create QuizNest as a game and upload the signed AAB to a testing track using Play App Signing. The package ID is io.github.tanay_dwivedi40.quiznest and the app targets API 36. Increment versionCode in android/app/build.gradle for each subsequent upload.
6. Prepare the store listing (including the 512 x 512 icon, 1024 x 500 feature graphic, phone screenshots, and a support email). Complete App content, including Data safety, ads, content rating, target audience, and the public privacy policy URL. Review your declarations against the build you upload, and verify rights and attribution for the bundled quiz material. This build has no app network permission, ads, accounts, or analytics; quiz data remains on the device.
7. New personal developer accounts created after November 13, 2023 need a closed test with at least 12 testers continuously opted in for 14 days before applying for production access. See https://support.google.com/googleplay/android-developer/answer/14151465.
