# Folder Management Feature Implementation

## User Request
The user wants:
1. A Settings tab where they can add/edit/delete folder paths
2. Multiple folder paths can be saved
3. All PDFs/Docs from selected folders appear in the library/home
4. Works in the webapp

## Implementation Plan

### 1. Type Definition Updates (`src/types/document.ts`)
- Add `folderPaths: string[]` to `ReaderSettings` interface

### 2. Settings UI Component (`src/ui/settings.tsx` or similar)
- Input field for folder path
- Add button
- List of saved folders with edit/delete buttons
- Save settings

### 3. Folder Scanning Logic (`src/main.ts`)
- On startup, scan all saved folderPaths
- Find supported files (PDF, DOCX, EPUB, MD, TXT)
- Add them to libraryBooks

### 4. Main Updates (`src/main.ts`)
- Update loadSettings/saveSettings to handle folderPaths array
- Add startup scanning logic
- Update library subtitle to show total count from all folders

Let me implement this step by step.