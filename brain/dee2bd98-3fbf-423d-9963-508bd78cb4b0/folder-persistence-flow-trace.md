# Folder Persistence - Complete Flow Trace

## Issue Summary
User reports: "after reloading it the same it asks for the folder, like select book folder, it must be present after i have selected the folder but it is not the case"

## Current Implementation Flow

### 1. When User Selects Folder (handleFolderFiles)
```typescript
function handleFolderFiles(fileList: FileList | null): void {
  if (!fileList || fileList.length === 0) return;
  const books: LibraryBook[] = [];
  let folderName = 'Library';

  // Use last opened folder if no files selected (to restore previous session)
  const savedFolder = (settings as any).lastOpenedFolder || 'Library';

  Array.from(fileList).forEach((file) => {
    const format = detectDocumentFormat(file);
    if (!format) return;
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    if (rel && folderName === 'Library') {
      folderName = rel.split('/')[0] || 'Library';
    }
    // ... add book
  });

  if (books.length === 0) {
    // RESTORE mode: no files but has saved folder
    if (folderName !== 'Library' && savedFolder) {
      // This restores without re-prompting
      libraryBooks = [];
      activeFolderName = folderName || savedFolder;
      showLibraryView();
      showToast(`Restored folder: ${folderName}`);
      return;
    }
    showToast('No supported books found.');
    return;
  }

  // SAVE mode: files found, save folder path
  libraryBooks = books;
  activeFolderName = folderName;
  settings.lastOpenedFolder = folderName;  // <-- SAVE HAPPENS HERE
  saveSettings(settings);  // <-- Persists to localStorage
  
  showLibraryView();
  showToast(`Loaded ${books.length} books from ${folderName}`);
}
```

### 2. On Startup
```typescript
// Init
applySettingsToDom();
createIcons({ icons });

// Restore last opened folder view on startup
if (settings.lastOpenedFolder) {
  activeFolderName = settings.lastOpenedFolder;
  showLibraryView();
}
```

### 3. Display Subtitle
```typescript
docSubtitleEl.textContent =
  libraryBooks.length > 0 || settings.lastOpenedFolder
    ? libraryBooks.length > 0
      ? `${activeFolderName} • ${libraryBooks.length} books`
      : ` ${activeFolderName} • Ready`
    : 'PDF, DOCX, EPUB, MD, TXT Reflow';
```

## Potential Issues

### Issue 1: File paths not having webkitRelativePath
If the user selects files via normal file dialog (not using directory upload), `webkitRelativePath` might be empty, so `folderName` stays as 'Library', and the saved folder becomes 'Library' instead of the actual selected folder.

### Issue 2: Browser localStorage restrictions
Some browsers or modes might block localStorage, or it might be cleared on certain events.

### Issue 3: Timing of restoration
The startup restoration happens after `applySettingsToDom()` and `createIcons()`, but maybe the library view isn't fully initialized yet.

### Issue 4: Empty folder name
If `folderName` ends up being empty string or undefined, the save would store empty, and restoration would fail the `if (settings.lastOpenedFolder)` check.

## Debugging Steps

1. **Check localStorage after selecting folder**: Look for `flowread_settings_v1` key
2. **Verify folder name extraction**: Check if `webkitRelativePath` has the expected format
3. **Test with explicit folder path**: Make sure the folder name extraction logic works

## Quick Fix Suggestion

Add better folder name extraction fallback and ensure save always happens: