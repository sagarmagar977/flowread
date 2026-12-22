# Folder Management Feature - User Guide

## ✅ Feature Implemented

The folder management feature is now available in FlowRead AI. Here's what you can do:

### Adding Folder Paths
1. **Open Settings**: Click the "Settings" button in the FlowRead AI interface
2. **Enter Folder Path**: In the settings panel, type a folder path (e.g., `C:\Books` on Windows or `/home/books` on Mac/Linux)
3. **Add Folder**: Click the "Add Folder" button
4. **Repeat**: Add multiple folder paths if desired
5. **Save**: Click "Save Settings" to persist the changes

### Loading Books
1. After adding folder paths, click "Select Folder" in the main FlowRead AI interface
2. Navigate to one of your saved folders or browse to a new location
3. Select PDF, DOCX, EPUB, MD, or TXT files
4. The books will appear in the library

### Across Restarts
- When you restart the app, saved folder paths are automatically read from localStorage
- A toast message will inform you: "Found X saved folder(s) - select files to load them"
- You can then select files from those folders

### Managing Folders
- **Add**: Enter a new path and click "Add Folder"
- **Remove**: Click the "Remove" button next to any folder in the list
- **Edit**: Simply add a new path (duplicates are automatically avoided)

### Important Note (Web Security)
Due to browser security restrictions:
- The app saves folder paths in settings
- However, you still need to manually select files via the "Select Folder" button
- The browser prevents web apps from arbitrarily reading local folders
- This is a security feature, not a limitation of the app

### Folder Path Formats
- **Windows**: `C:\Users\Name\Books` or `D:\Reading\Materials`
- **Mac/Linux**: `/Users/name/Books` or `/home/user/Books`
- **Network paths**: `\\server\share\folder` (if accessible)

### Testing the Feature
1. Open FlowRead AI
2. Click Settings (gear icon or button in UI)
3. Add a folder path: `C:\test` or create a test folder
4. Add a PDF file to that test folder
5. Close and reopen the app
6. The saved folder should be remembered
7. Click "Select Folder" and navigate to your test folder
8. The PDF should appear in the library

## Files Modified
- `src/types/document.ts` - Added `folderPaths` to ReaderSettings
- `src/main.ts` - Added folderPaths handling, startup scanning, saveSettings update
- `src/ui/settings.tsx` - Created Settings Panel component (new file)

## Artifacts Created
- `brain\dee2bd98-3fbf-423d-9963-508bd78cb4b0\folder-management-complete.md` - Full implementation guide
- `brain\dee2bd98-3fbf-423d-9963-508bd78cb4b0\folder-management-planning.md` - Planning document

The feature now allows you to save folder paths in settings and have them remembered across restarts, exactly as you requested!