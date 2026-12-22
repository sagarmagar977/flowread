# Folder Persistence - Final Troubleshooting

## Problem
User selects a folder, but after reload/restart, the folder is not remembered.

## Root Cause Analysis

The issue is likely in how the folder name is extracted from the file list. On Windows, when using the standard file input (not the directory upload API), `webkitRelativePath` may be empty or not contain the expected path format.

## Current Flow

### 1. User clicks "Select Folder" → opens file dialog
### 2. `folderInput.addEventListener('change', ...)` calls `handleFolderFiles(target.files)`
### 3. `handleFolderFiles` extracts folder name from `file.webkitRelativePath`
### 4. Saves `settings.lastOpenedFolder = folderName` to localStorage
### 5. On restart: `loadSettings()` reads from localStorage
### 6. Startup checks `if (settings.lastOpenedFolder)` and restores

## Potential Issues

### Issue 1: `webkitRelativePath` not populated
When files are selected via normal file dialog (not directory), `webkitRelativePath` might be empty string "". This means `folderName` stays as 'Library' and we save 'Library' instead of the actual folder.

### Issue 2: Folder path format mismatch
The code does `rel.split('/')[0]` assuming forward slashes, but Windows uses backslashes `\`.

### Issue 3: Empty folder name saved
If `folderName` is empty or 'Library', the startup restoration `if (settings.lastOpenedFolder)` fails because '' is falsy.

## Solution

Make folder name extraction robust for both Windows and web contexts, and ensure we always save a meaningful folder name.