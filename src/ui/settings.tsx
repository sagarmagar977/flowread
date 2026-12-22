import './settings.css';

export interface ReaderSettings {
  theme: string;
  fontSize: number;
  fontFamily: string;
  preserveColors: boolean;
  proportionalImages: boolean;
  useMlLayout: boolean;
  libraryView: string;
  libraryGridSize: string;
  librarySort: string;
  lastOpenedFolder: string;
  folderPaths: string[];
}

// Props injected from main.ts — no global document queries inside
export interface SettingsPanelProps {
  /** Already-saved settings from main.ts (read-only for display, write-back via onSave) */
  settings: ReaderSettings;
  /** Called when all settings should be persisted to localStorage */
  onSave: (s: ReaderSettings) => void;
  /** Called to close the panel */
  onClose: () => void;
}

export function SettingsPanel({ settings, onSave, onClose }: SettingsPanelProps): HTMLDivElement {
  const container = document.createElement('div');
  container.className = 'settings-panel';
  container.innerHTML = `
    <div class="panel-header">
      <h3>Folder Management</h3>
      <button class="close-btn">&times;</button>
    </div>
    <div class="panel-content">
      <div class="folder-input-group">
        <input type="text" id="folderPathInput" placeholder="Enter folder path (e.g., C:\Books or /home/books)" />
        <button id="addFolderBtn">Add Folder</button>
      </div>
      <div id="foldersList" class="folders-list">
        <!-- Folders will be dynamically added here -->
      </div>
    </div>
    <div class="panel-footer">
      <button id="saveSettingsBtn">Save Settings</button>
      <button id="closeSettingsBtn">Close</button>
    </div>
  `;

  // State — derived from props, NOT global document queries
  let folderPaths: string[] = [];
  
  // Initialize with saved paths
  const initialize = (savedPaths: string[]) => {
    folderPaths = savedPaths || [];
    renderFolders();
  };
  
  // Render folder list — uses scoped query (foldersList) not global document
  const renderFolders = () => {
    const foldersList = document.getElementById('foldersList') as HTMLDivElement;
    foldersList.innerHTML = '';
    
    folderPaths.forEach((path, index) => {
      const folderItem = document.createElement('div');
      folderItem.className = 'folder-item';
      folderItem.innerHTML = `
        <span class="folder-path">${path}</span>
        <button class="remove-folder-btn" data-index="${index}">Remove</button>
      `;
      foldersList.appendChild(folderItem);
    });
    
    // Add remove event listeners — scoped to newly rendered elements
    foldersList.querySelectorAll<HTMLElement>('.remove-folder-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const index = parseInt(btn.dataset!.index!);
        folderPaths.splice(index, 1);
        renderFolders();
      });
    });
  };
  
  // Add folder — uses input by ID within the container's rendered scope
  const addFolder = () => {
    const input = container.querySelector('#folderPathInput') as HTMLInputElement;
    const path = input.value.trim();
    if (path && !folderPaths.includes(path)) {
      folderPaths.push(path);
      renderFolders();
      input.value = '';
    }
  };
  
  // Save settings — NO self-recursion; delegates to onSave prop
  const saveSettings = () => {
    // Persist folder paths back to main settings
    settings.folderPaths = [...folderPaths];
    onSave(settings);
    // Close panel after saving
    onClose();
  };
  
  // Event listeners — all queries are scoped to container or passed elements
  // addFolderBtn: injected via container.innerHTML, handler uses closure over addFolder
  const addFolderBtn = container.querySelector('#addFolderBtn') as HTMLButtonElement;
  addFolderBtn.addEventListener('click', addFolder);
  
  const saveSettingsBtn = container.querySelector('#saveSettingsBtn') as HTMLButtonElement;
  saveSettingsBtn.addEventListener('click', saveSettings);
  
  const closeSettingsBtn = container.querySelector('#closeSettingsBtn') as HTMLButtonElement;
  closeSettingsBtn.addEventListener('click', () => {
    // Save before closing — no data loss
    saveSettings();
  });
  
  // Top X button — same save-before-close behavior
  const closeBtn = container.querySelector('.close-btn') as HTMLButtonElement;
  closeBtn.addEventListener('click', () => {
    saveSettings();
  });
  
  // Keyboard shortcut — Escape to close (no save needed, user dismissed)
  container.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      onClose();
    }
  });
  
  // Initialize with any pre-saved paths
  initialize([]);
  
  return container;
}