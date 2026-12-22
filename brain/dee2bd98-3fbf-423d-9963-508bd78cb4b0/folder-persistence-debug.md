# Folder Persistence - Debug Troubleshooting

## Issue
User reports: "after reloading it the same it asks for the folder, like select book folder, it must be present after i have selected the folder but it is not the case"

## Root Cause Analysis

Let me trace through the flow:

### 1. Saving the folder (when user selects files)
- `handleFolderFiles()` is called with file list
- After loading books: `settings.lastOpenedFolder = folderName; saveSettings(settings);` (line 369)
- This should persist to `localStorage` under key `flowread_settings_v1`

### 2. Restoring on startup
- `loadSettings()` reads from `localStorage` and returns `lastOpenedFolder`
- Startup code (lines 793-794):
```typescript
if (settings.lastOpenedFolder) {
  activeFolderName = settings.lastOpenedFolder;
  showLibraryView();
}
```

### 3. Displaying folder in subtitle
- `showLibraryView()` sets:
```typescript
docSubtitleEl.textContent =
  libraryBooks.length > 0 || settings.lastOpenedFolder
    ? libraryBooks.length > 0
      ? `${activeFolderName} • ${libraryBooks.length} books`
      : ` ${activeFolderName} • Ready`
    : 'PDF, DOCX, EPUB, MD, TXT Reflow';
```

## Possible Issues

1. **localStorage not saving**: Maybe the browser doesn't allow localStorage or it's cleared
2. **Settings not loading**: `loadSettings()` might not be picking up the saved value
3. **Startup code not executing**: The restoration logic might not be running
4. **Folder path mismatch**: The saved path might not match on restart

## Quick Test

To verify the feature is working, check:

1. Open Application Developer Tools (F12) → Application → Local Storage
2. Look for `flowread_settings_v1` key
3. It should contain: `{"theme":"dark",...,"lastOpenedFolder":"FolderName"}`

If the key doesn't exist or is empty, the save is failing. If it exists but folder isn't restored, the startup logic has an issue.

## Fixes Applied

1. ✅ Added `lastOpenedFolder: ''` to defaultSettings
2. ✅ Added startup restoration: `if (settings.lastOpenedFolder) { activeFolderName = settings.lastOpenedFolder; showLibraryView(); }`
3. ✅ Updated subtitle to show folder even without books
4. ✅ Added fallback restore when no files selected but saved folder exists

Let me know if you'd like me to test this or add more debugging!