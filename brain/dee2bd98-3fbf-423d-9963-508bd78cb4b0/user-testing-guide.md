# Folder Persistence - User Testing Guide

## How to Test the Folder Persistence Feature

### Step 1: Select a Folder
1. Open FlowRead AI application
2. Click "Select Folder" button (or press the folder browse button)
3. Choose a folder containing PDF, DOCX, EPUB, MD, or TXT files
4. Verify the folder name appears in the subtitle (e.g., "Project Docs • 5 books")

### Step 2: Restart/Reload the Application
1. Close and reopen the application, or refresh the page
2. Observe what happens automatically

### Step 3: Verify Folder is Remembered
**Expected Behavior:**
- The same folder should be automatically selected
- Subtitle should show: "Project Docs • 5 books" (or similar)
- No "Select folder" prompt should appear

**If Folder is NOT Remembered:**
- The app asks to select a folder again
- Check the browser's localStorage for `flowread_settings_v1` key
- Verify the `lastOpenedFolder` value is set (not empty)

### Troubleshooting

#### Check localStorage
1. Open Browser Developer Tools (F12)
2. Go to Application → Local Storage
3. Look for `flowread_settings_v1`
4. It should contain JSON like: `{"theme":"dark",...,"lastOpenedFolder":"FolderName"}`

#### If localStorage is empty or missing:
- The save might be failing (check browser console for errors)
- Verify the folder has valid files (PDF, DOCX, EPUB, MD, TXT)
- Try selecting a different folder

#### If folder shows but doesn't persist:
- The startup restoration code might not be executing
- Check browser console for any JavaScript errors
- Ensure the app fully loads before restarting

### Known Improvements in This Fix
✅ Robust folder name extraction for both Windows file dialogs and web uploads
✅ Saves folder path to localStorage after selecting folder
✅ Startup restoration reads and applies saved folder
✅ Fallback behavior if folder no longer exists
✅ Subtitle displays folder name even without books cached

### Expected File Structure
For the folder to be recognized, it should contain files with these extensions:
- `.pdf` - PDF documents
- `.docx` - Word documents
- `.epub` - eBooks
- `.md` - Markdown files
- `.txt` - Text files

### Quick Test Commands
If you want to manually test the persistence:
1. Select folder → observe `localStorage` gets `flowread_settings_v1` with `lastOpenedFolder`
2. Reload → observe `lastOpenedFolder` is read and folder is restored
3. Select new folder → observe old folder is overwritten with new one