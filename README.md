# FlowRead AI

FlowRead AI is a local-first document reader that turns documents into a continuous, adjustable reading view. The same TypeScript web app runs in a browser and inside the Android app built with Capacitor.

## Features

- Opens PDF, DOCX, EPUB, Markdown, and plain-text documents.
- Reflows extracted text into a reader with adjustable font, theme, colors, and image sizing.
- Parses PDF pages with a geometric layout engine, then selectively reviews flagged pages with an on-device ONNX layout model.
- Saves parsed PDF pages, chapter navigation data, settings, and reading positions in browser or WebView storage.
- Supports PDF bookmarks and mapped contents entries for chapter navigation when the PDF provides usable structure.
- Can open files and folders from the browser or Android document picker.

Parsing and the optional layout review run on the device. No application server is required for document processing. Browser storage is scoped to the current origin, so localhost and a deployed site keep separate caches and reading positions.

## Technology

- Vite and TypeScript for the web app
- PDF.js for PDF parsing and rendering
- Mammoth for DOCX, JSZip for EPUB, and Marked for Markdown
- ONNX Runtime Web for selective on-device layout review
- Capacitor 8 and Gradle for Android packaging

## Run in a browser

Install dependencies and start the development server:

```powershell
npm install
npm run dev
```

For a production build and local preview:

```powershell
npm run build
npm run preview
```

## Build an Android debug APK

### Requirements

- Node.js and npm
- Android Studio with Android SDK Platform 37 installed
- A Java version supported by the Android Gradle Plugin; Android Studio's bundled JDK is the simplest choice
- An Android device or emulator for installation and testing

If Android Studio is installed but Java is not on `PATH`, point this PowerShell session at its bundled JDK before running Gradle:

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
java -version
```

Adjust `JAVA_HOME` if Android Studio or your JDK is installed somewhere else.

If Gradle reports `JAVA_HOME is set to an invalid directory`, verify that the selected folder contains `bin\java.exe`:

```powershell
Test-Path "$env:JAVA_HOME\bin\java.exe"
```

If this returns `False`, install Android Studio (which includes a JDK) or install a compatible JDK, then set `JAVA_HOME` to that JDK's actual folder. The path above is only an example and may not exist on your machine.

From the project root in PowerShell, build the web app, copy it into the Android project, and build the APK:

```powershell
npm install
npm run cap:sync
Set-Location android
.\gradlew.bat assembleDebug
Set-Location ..
```

The debug APK is written to:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

To install it on a connected device with Android Debug Bridge available:

```powershell
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

`npm run cap:sync` runs the web production build and then `npx cap sync android`. Run it again after changing web code so the APK includes the latest app files.

You can also open the native project in Android Studio after syncing:

```powershell
npm run cap:open
```

## Release APK

To create an unsigned release build:

```powershell
npm run cap:sync
Set-Location android
.\gradlew.bat assembleRelease
Set-Location ..
```

The release output is normally:

```text
android/app/build/outputs/apk/release/app-release-unsigned.apk
```

This project does not define a release signing configuration. Sign the APK with your own private signing key before distributing it. Do not commit a keystore or its passwords to the repository.

## Project layout

```text
src/
  main.ts              App startup, library, reader, navigation, and caching flow
  parsers/             PDF, DOCX, EPUB, Markdown, and text parsers
  ml/                  ONNX layout model and model storage
  native/              Capacitor Android folder integration
  ui/                  Reader rendering, settings, library, and cropper
  utils/               Parse cache and shared utilities
android/               Capacitor Android project and Gradle wrapper
public/models/         Bundled ONNX layout model
```

## Notes

- Android application ID: `com.flowread.ai`
- Android minimum SDK: 26
- Android compile and target SDK: 37
- The debug APK is intended for development and testing. Store or public distribution requires a signed release build.
- PDF and layout parsing performance depends on the device, PDF complexity, and available browser or WebView storage.
- `test_docs/` is intentionally Git-ignored. Local PDFs placed there are not included when the project is cloned.
