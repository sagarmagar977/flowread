# Folder Persistence Debug - Issue Analysis

## Problem
User selects a folder, it shows up, but after refresh/restart, the folder is lost.

## Root Cause Analysis

Let me trace through the save/load cycle:

### 1. When User Selects Folder (handleFolderFiles)
The function should save the folder path to settings.lastOpenedFolder AND add it to folderPaths array.

Looking at the code, I see that `handleFolderFiles` saves:
```typescript
settings.lastOpenedFolder = folderName;
saveSettings(settings);
```

But I need to also add to `folderPaths` array and save that too.

### 2. On Startup
`loadSettings()` reads from localStorage and merges with defaults:
```typescript
const merged: ReaderSettings = { ...defaultSettings, ...parsed };
merged.folderPaths = merged.folderPaths || [];
merged.lastOpenedFolder = merged.lastOpenedFolder || '';
```

### 3. The Problem
The `folderPaths` array is initialized as `[]` in defaultSettings, but when loading from localStorage, if the saved JSON has `folderPaths: [...]`, it should be overridden by the parsed value. However, there might be an issue with how the merge works.

Let me verify the exact code flow and fix the issues.