import { Capacitor, registerPlugin } from '@capacitor/core';

interface NativeFolderFile {
  name: string;
  relativePath: string;
  type: string;
  data: string;
}

export interface NativeFolder {
  uri: string;
  name: string;
}

interface NativeFolderContent extends NativeFolder {
  files: NativeFolderFile[];
}

interface FolderPickerPlugin {
  pickFolder(): Promise<NativeFolderContent>;
  listFolders(): Promise<{ folders: NativeFolder[] }>;
  loadFolder(options: { uri: string }): Promise<NativeFolderContent>;
  removeFolder(options: { uri: string }): Promise<void>;
}

const FolderPicker = registerPlugin<FolderPickerPlugin>('FolderPicker');

export function isNativeAndroid(): boolean {
  return Capacitor.getPlatform() === 'android';
}

export async function pickNativeFolder(): Promise<{ folder: NativeFolder; files: File[] }> {
  return convertContent(await FolderPicker.pickFolder());
}

export async function loadNativeFolder(uri: string): Promise<{ folder: NativeFolder; files: File[] }> {
  return convertContent(await FolderPicker.loadFolder({ uri }));
}

export async function listNativeFolders(): Promise<NativeFolder[]> {
  return (await FolderPicker.listFolders()).folders;
}

export async function removeNativeFolder(uri: string): Promise<void> {
  await FolderPicker.removeFolder({ uri });
}

function convertContent(content: NativeFolderContent): { folder: NativeFolder; files: File[] } {
  const files = content.files.map((entry) => {
    const raw = atob(entry.data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const file = new File([bytes], entry.name, { type: entry.type });
    Object.defineProperty(file, 'webkitRelativePath', { value: entry.relativePath });
    return file;
  });
  return { folder: { uri: content.uri, name: content.name }, files };
}
