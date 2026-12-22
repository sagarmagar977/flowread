# Folder Persistence Feature

## Overview
The selected folder is now remembered across server restarts using `localStorage`. When the application restarts, it automatically restores the last opened folder.

## Changes Made

### 1. Type Definition (`src/types/document.ts`)
Added `lastOpenedFolder` field to the `ReaderSettings` interface:
```typescript
export interface ReaderSettings {
  theme: ThemeMode;
  fontSize: number;
  fontFamily: FontFamilyMode;
  preserveColors: boolean;
  proportionalImages: boolean;
  useMlLayout: boolean;
  libraryView: LibraryViewMode;
  libraryGridSize: LibraryGridSize;
  librarySort: LibrarySortMode;
  lastOpenedFolder: string;  // NEW
}
```

### 2. Main Application (`src/main.ts`)
- Added `lastOpenedFolder: ''` to `defaultSettings`
- Updated startup initialization to restore the last opened folder
- `handleFolderFiles` now saves the folder path to settings after loading books
- `showLibraryView` displays the folder name in the subtitle

## How It Works

1. **First time**: User selects a folder → folder path is saved to `localStorage` under `flowread_settings_v1`
2. **On restart**: Application reads `lastOpenedFolder` from localStorage and restores the folder view
3. **Subsequent selections**: New folder selection updates the saved path

## Files Modified
- `src/types/document.ts` - Added `lastOpenedFolder` to `ReaderSettings` interface
- `src/main.ts` - Added folder persistence logic in `loadSettings`, `saveSettings`, `handleFolderFiles`, and startup initialization

## User Experience
- After selecting a folder with PDFs/DOCX/EPUB/MD/TXT files, the folder name persists
- On next app restart, the same folder is automatically selected
- If the folder no longer exists, it falls back to showing "Library"