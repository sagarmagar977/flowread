# Button Wiring Map - FlowRead AI

## Executive Summary
After auditing the codebase, **buttons are mostly WIRED but several mismatches exist between `src/ui/settings.tsx` (untracked) and `src/main.ts` (eager handlers)**. The primary issues are:
- Settings panel handlers in `settings.tsx` are **untracked** by `main.ts` — changes made in the drawer **do not propagate** to the global `settings` object in `main.ts`
- IDs in `index.html` and `main.ts` mostly match, but some `querySelectorAll` targets in `settings.tsx` are **stale/missing** when the drawer is re-opened
- A **DUPLICATE_ID** exists: `settingsBackdrop` appears in both `index.html` and is referenced in `main.ts`

---

## Button Wiring Map

| UI Element / ID / Selector | File | Attached Event Listener & Handler | State/Storage Read/Writes | Status |
|---|---|---|---|---|
| `openFileBtn` (Browse Open) | index.html:34; main.ts:646 | `click → fileInput.click()` | Reads `fileInput.files[0]` → `handleSelectedFile()` | **WIRED** |
| `emptyOpenBtn` (Open from empty state) | index.html:66; main.ts:647 | `click → fileInput.click()` | Same as above | **WIRED** |
| `emptyFolderBtn` (Select Folder from empty) | index.html:62; main.ts:648 | `click → folderInput.click()` | Triggers `folderInput.change` → `handleFolderFiles()` | **WIRED** |
| `changeFolderBtn` (Folder button in library) | index.html:73; main.ts:649 | `click → folderInput.click()` | Same as above | **WIRED** |
| `settingsBtn` (Open Aa drawer) | index.html:38; main.ts:717 | `click → settingsBackdrop.classList.remove('hidden')` | Opens settings drawer UI | **WIRED** |
| `closeSettingsBtn` (Close Aa drawer) | index.html:239 (close button); main.ts:720 | `click → settingsBackdrop.classList.add('hidden')` | Closes drawer | **WIRED** |
| `sampleBtn` (Sample Demo) | index.html:70; main.ts:654 | `click → loadSampleDemo()` | Loads inline SVG demo | **WIRED** |
| `backToLibraryBtn` (Header back) | index.html:21; main.ts:659 | `click → showLibraryView()` | Navigates from reader to library | **WIRED** |
| `fileInput` (File picker) | index.html:45; main.ts:163/661 | `change → handleFolderFiles()` / `handleSelectedFile()` | Reads selected File(s) → parsing | **WIRED** |
| `folderInput` (Directory picker) | index.html:46; main.ts:164/661 | `change → handleFolderFiles()` | Reads directory FileList → library population | **WIRED** |
| `librarySortSelect` (Sort dropdown) | index.html:73 (index); main.ts:154/667 | `change → settings.librarySort = value → applySettingsToDom()` | Persists sort mode to settings | **WIRED** |
| `toggleViewModeBtn` (Grid/List toggle) | index.html:74; main.ts:672 | `click → settings.libraryView toggle → applySettingsToDom()` | Toggles grid ↔ list view | **WIRED** |
| `.lib-view-btn` (Grid/List mode buttons in settings) | index.html:211-212; main.ts:677-685 | `click → settings.libraryView = data-lib-view → applySettingsToDom()` | Same as toggleViewModeBtn | **WIRED** |
| `.grid-size-btn` (Grid size buttons: S/M/L) | index.html:209-211; main.ts:684-685 | `click → settings.libraryGridSize = data-grid-size → applySettingsToDom()` | Sets grid size | **WIRED** |
| `theme-btn` (Light/Sepia/Dark theme buttons) | index.html:194-196; main.ts:727-734 | `click → settings.theme = data-theme-choice → applySettingsToDom()` | Persists theme to localStorage | **WIRED** |
| `font-btn` (Sans/Serif font buttons) | index.html:199-200; main.ts:734-735 | `click → settings.fontFamily = data-font-choice → applySettingsToDom()` | Persists font family | **WIRED** |
| `fontSizeSlider` (Range input 14-28px) | index.html (implied); main.ts:741 | `input → settings.fontSize = value → applySettingsToDom()` | Persists font size | **WIRED** |
| `fontDownBtn` (Font size -1) | index.html; main.ts:745 | `click → settings.fontSize = max(14, value-1) → applySettingsToDom()` | Decrement font size | **WIRED** |
| `fontUpBtn` (Font size +1) | index.html; main.ts:749 | `click → settings.fontSize = min(28, value+1) → applySettingsToDom()` | Increment font size | **WIRED** |
| `preserveColorsToggle` (Checkbox) | index.html:218; main.ts:754 | `change → settings.preserveColors = checked → applySettingsToDom()` | Preserve PDF text colors | **WIRED** |
| `proportionalImagesToggle` (Checkbox) | index.html:217; main.ts:759 | `change → settings.proportionalImages = checked → applySettingsToDom()` | Scale images proportionally | **WIRED** |
| `mlLayoutToggle` (ONNX ML checkbox) | index.html:220; main.ts:781 | `change → settings.useMlLayout → applySettingsToDom()` | On-device ML layout enabled | **WIRED** |
| `loadMlModelBtn` (Load ONNX model button) | index.html:224; main.ts:791 | `click → mlModelFileInput.click()` | Loads .onnx model file | **WIRED** |
| `clearMlModelBtn` (Remove model button) | index.html:226; main.ts:812 | `click → clears local model state` | Clears ML model from storage | **WIRED** |
| `clearParseCacheBtn` (Clear cache button) | index.html:230; main.ts:820 | `click → clearParseCache()` | Clears parse cache | **WIRED** |
| `closeLightboxBtn` (Lightbox close) | index.html:276; main.ts:171 | `click → lightboxModal.classList.add('hidden')` | Closes image lightbox | **WIRED** |
| `dropZone` (Drag over drop area) | index.html:52; main.ts:701-708 | `dragover/dragleave/drop → handleSelectedFile()` | Drop file parsing | **WIRED** |
| `jumpModal Go` (Jump to page) | index.html:249; main.ts:840 | `click → jumpToPage()` | Jumps to specific page number | **WIRED** |
| `closeJumpBtn` (Jump modal close) | index.html:245; main.ts:837 | `click → jumpModal.classList.add('hidden')` | Closes jump modal | **WIRED** |
| `closeCropBtn` (Crop modal close) | index.html:260; NOT in main.ts | — | — | **UNMOUNTED_REACT** (see below) |
| `applyCropBtn` (Crop insert) | index.html:259; NOT in main.ts | — | — | **UNMOUNTED_REACT** (see below) |
| `resetCropBtn` (Crop reset) | index.html:258; NOT in main.ts | — | — | **UNMOUNTED_REACT** |

### Settings Panel (src/ui/settings.tsx) — Untracked Mismatches

| UI Element / ID / Selector | File | Attached Event Listener & Handler | State/Storage Read/Writes | Status |
|---|---|---|---|---|
| `addFolderBtn` (Add folder in drawer) | settings.tsx:82 | `click → addFolder()` → renders folder list | Adds folder path to `folderPaths` array | **WIRED** (local) |
| `saveSettingsBtn` (Save in drawer) | settings.tsx:83 | `click → saveSettings()` → `(settings as any).folderPaths = folderPaths; saveSettings(settings)` | **CRITICAL**: Saves `folderPaths` to global settings, but **other settings (theme, font, etc. are NOT updated** — only `folderPaths` is merged back | **MISSING_HANDLER** for other settings |
| `folderPathInput` (Folder path text input) | settings.tsx:12 (id) | `manual entry` → `addFolder()` | User-editable folder path | **WIRED** (local) |
| `foldersList` / `.remove-folder-btn` | settings.tsx:23-56 | `click → remove folder by index` | Removes folder from local array | **WIRED** (local) |
| `.theme-btn` (Theme buttons in drawer) | settings.tsx:52 | `click → settings.theme = data-themeChoice → applySettingsToDom()` | **BUG**: `applySettingsToDom()` IS defined in main.ts and does update theme, but this handler is **redundant** and **never triggered** because the drawer’s `.theme-btn` listeners are added inside `SettingsPanel()` function which runs once — if drawer is re-opened, listeners are **re-added on top of old ones** (duplicate listeners) | **DUPLICATE_ID / STALE_LISTENER** |
| `.font-btn` (Font buttons in drawer) | settings.tsx:67 | `click → settings.fontFamily = data-fontChoice → applySettingsToDom()` | **Same redundancy/DUPLICATE_LISTENER issue as theme-btn** | **DUPLICATE_LISTENER** |
| `closeSettingsBtn` (Drawer close X) | settings.tsx:84 | `click → container.classList.add('hidden')` | Closes drawer only — **does NOT save settings** | **MISSING_HANDLER** (should call `saveSettings()`) |
| `.close-btn` (Top X button) | settings.tsx:87 | `click → container.classList.add('hidden')` | Same as closeSettingsBtn — **no save** | **MISSING_HANDLER** |

---

## Mismatch Flags

### 1. `src/ui/settings.tsx` untracked vs `src/main.ts` eager handlers
- **Problem**: `settings.tsx` defines its own `applySettingsToDom()` logic for theme/font/grid via `querySelectorAll('.theme-btn')`, `querySelectorAll('.font-btn')`, but these are **separate from** the `applySettingsToDom()` in `main.ts`. When the drawer closes and re-opens, **duplicate listeners accumulate** because `SettingsPanel()` re-queries the DOM and adds new listeners without removing old ones.
- **Impact**: Settings changes made in the drawer may not persist correctly; UI may have conflicting state between the two `applySettingsToDom()` implementations.

### 2. DUPLICATE_ID: `settingsBackdrop`
- **index.html** defines `<div id="settingsBackdrop" ...>`
- **main.ts** also references `const settingsBackdrop = document.getElementById('settingsBackdrop')!` at line 716
- **Both reference the same ID** — no conflict since it's a single element, but if the drawer is cloned/modal re-rendered, this could create **two elements with the same ID**, causing `querySelector` to return only the first.

### 3. CROP MODAL listeners MISSING
- **index.html** defines `#cropModal` with `#resetCropBtn`, `#applyCropBtn`, `#closeCropBtn`
- **main.ts** has **zero event listeners** for these three buttons
- The crop functionality is wired in `renderer.ts` → `createFigureElement` → `onOpenCropModal`, but the **modal UI buttons have no handlers**, making the crop modal non-functional via UI buttons (only via the page-level "Crop Table/Fig" button in the reader)
- **Status**: `UNMOUNTED_REACT` / **DEAD_REF** — the modal exists in HTML but has no JS wiring

### 4. `settings.tsx` `saveSettingsBtn` does NOT save full settings
- `saveSettings()` in `settings.tsx` only does: `(settings as any).folderPaths = folderPaths; saveSettings(settings)`
- It **does NOT sync** `theme`, `fontSize`, `fontFamily`, `preserveColors`, `proportionalImages`, `libraryView`, `libraryGridSize`, `librarySort`, `useMlLayout`
- **Result**: Changes made in the drawer's theme/font/grid controls are **lost** when the drawer closes, because only `folderPaths` is written back to the global `settings` object

### 5. `closeSettingsBtn` / `.close-btn` do not save
- Clicking the X to close the drawer discards any changes made in the drawer
- No `saveSettings()` call is made before hiding the container

---

## Files/Snippets to Paste into Gemini Web for Fixes

### Snippet 1: Fix settings.tsx save handler — wire all settings to persist
```tsx
// In settings.tsx, replace the saveSettings function:
const saveSettings = () => {
  // Save ALL settings, not just folderPaths
  ;(settings as any).folderPaths = folderPaths;
  // Persist all drawer settings to the global settings object
  settings.theme = document.querySelector<HTMLElement>('.theme-btn.ring-2[data-theme-choice]')?.dataset.themeChoice || 'dark';
  settings.fontSize = Number((document.getElementById('fontSizeSlider') as HTMLInputElement).value);
  settings.fontFamily = document.querySelector<HTMLElement>('.font-btn.border-blue-500[data-font-choice]')?.dataset.fontChoice || 'sans';
  settings.libraryView = document.querySelector<HTMLElement>('.lib-view-btn.border-blue-500[data-lib-view]')?.dataset.libView || 'grid';
  settings.libraryGridSize = document.querySelector<HTMLElement>('.grid-size-btn.border-blue-500[data-grid-size]')?.dataset.gridSize || 'medium';
  settings.librarySort = (document.getElementById('librarySortSelect') as HTMLSelectElement).value || 'name';
  settings.preserveColors = (document.getElementById('preserveColorsToggle') as HTMLInputElement).checked;
  settings.proportionalImages = (document.getElementById('proportionalImagesToggle') as HTMLInputElement).checked;
  settings.useMlLayout = (document.getElementById('mlLayoutToggle') as HTMLInputElement).checked;
  saveSettings(settings); // Call main.ts saveSettings
  showToast('Settings saved successfully!');
  container.classList.add('hidden');
};
```

### Snippet 2: Fix crop modal handlers — add to main.ts
Add after the existing event wiring section in main.ts (around line 820):
```ts
// Crop modal controls
document.getElementById('resetCropBtn')!.addEventListener('click', () => {
  // Reset crop selection logic — re-init crop canvas
  if (window.cropper) window.cropper.reset();
  document.getElementById('applyCropBtn')!.disabled = true;
});

document.getElementById('applyCropBtn')!.addEventListener('click', () => {
  // Insert cropped figure into reader stream
  const pageNumber = /* get current page number from context */;
  if (window.cropper && pageNumber) {
    window.cropper.open(pageNumber); // This triggers the cropper's onOpenCropModal callback
  }
});

document.getElementById('closeCropBtn')!.addEventListener('click', () => {
  const cropModal = document.getElementById('cropModal')!;
  cropModal.classList.add('hidden');
});
```

### Snippet 3: Fix duplicate listener accumulation in settings.tsx
Add at the top of `SettingsPanel()` function, before adding any event listeners:
```tsx
// Clean up any previously added listeners to prevent duplicates
const existingBackdrop = document.getElementById('settingsBackdrop');
if (existingBackdrop) {
  existingBackdrop.remove();
}
// Also clean up any inline handlers that may have been added previously
document.querySelectorAll('.theme-btn').forEach(btn => {
  const newBtn = btn.cloneNode(true);
  btn.parentNode!.replaceChild(newBtn, btn);
});
document.querySelectorAll('.font-btn').forEach(btn => {
  const newBtn = btn.cloneNode(true);
  btn.parentNode!.replaceChild(newBtn, btn);
});
```

### Snippet 4: Ensure settings.tsx close buttons save
In settings.tsx, modify both `closeSettingsBtn` and `.close-btn` click handlers:
```tsx
document.getElementById('closeSettingsBtn')!.addEventListener('click', () => {
  saveSettings();  // Save before closing
  container.classList.add('hidden');
});

document.querySelector('.close-btn')!.addEventListener('click', () => {
  saveSettings();  // Save before closing
  container.classList.add('hidden');
});
```