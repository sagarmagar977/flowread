package com.flowread.ai;

import android.content.Intent;
import android.content.UriPermission;
import android.net.Uri;
import android.text.TextUtils;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "FolderPicker")
public class FolderPickerPlugin extends Plugin {
    private static final String PREFS = "flowread_folders";
    private static final String KEY_URIS = "uris";

    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "folderPickerResult");
    }

    @ActivityCallback
    private void folderPickerResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("Folder selection was cancelled");
            return;
        }
        Uri uri = result.getData().getData();
        int flags = result.getData().getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        try {
            if (!hasPersistedReadPermission(uri)) {
                if ((flags & Intent.FLAG_GRANT_READ_URI_PERMISSION) == 0) {
                    call.reject("Android did not grant persistent read access to this folder");
                    return;
                }
                getContext().getContentResolver().takePersistableUriPermission(uri, flags);
            }
            if (!hasPersistedReadPermission(uri)) {
                call.reject("Android could not keep access to this folder after closing the app");
                return;
            }
            JSObject content = readFolder(uri);
            List<String> saved = getSavedUris();
            if (!saved.contains(uri.toString())) saved.add(uri.toString());
            getContext().getSharedPreferences(PREFS, 0).edit().putString(KEY_URIS, TextUtils.join("\n", saved)).apply();
            call.resolve(content);
        } catch (Exception error) {
            call.reject("Could not save persistent access to the selected folder", error);
        }
    }

    @PluginMethod
    public void listFolders(PluginCall call) {
        JSArray result = new JSArray();
        for (String value : getSavedUris()) {
            Uri uri = Uri.parse(value);
            DocumentFile directory = DocumentFile.fromTreeUri(getContext(), uri);
            if (hasPersistedReadPermission(uri) && directory != null && directory.exists() && directory.canRead()) {
                JSObject row = new JSObject();
                row.put("uri", value);
                row.put("name", directory.getName() == null ? "Documents" : directory.getName());
                result.put(row);
            }
        }
        JSObject response = new JSObject();
        response.put("folders", result);
        call.resolve(response);
    }

    @PluginMethod
    public void loadFolder(PluginCall call) {
        String value = call.getString("uri");
        if (value == null) { call.reject("Missing folder URI"); return; }
        try { call.resolve(readFolder(Uri.parse(value))); }
        catch (Exception error) { call.reject("Could not read saved folder", error); }
    }

    @PluginMethod
    public void removeFolder(PluginCall call) {
        String value = call.getString("uri");
        if (value == null) { call.reject("Missing folder URI"); return; }
        List<String> saved = getSavedUris();
        saved.remove(value);
        getContext().getSharedPreferences(PREFS, 0).edit().putString(KEY_URIS, TextUtils.join("\n", saved)).apply();
        try {
            getContext().getContentResolver().releasePersistableUriPermission(Uri.parse(value), Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException ignored) { }
        call.resolve();
    }

    private List<String> getSavedUris() {
        String raw = getContext().getSharedPreferences(PREFS, 0).getString(KEY_URIS, "");
        List<String> values = new ArrayList<>();
        if (raw != null && !raw.isEmpty()) for (String line : raw.split("\n")) if (!line.isEmpty()) values.add(line);
        return values;
    }

    private boolean hasPersistedReadPermission(Uri uri) {
        for (UriPermission permission : getContext().getContentResolver().getPersistedUriPermissions()) {
            if (permission.getUri().equals(uri) && permission.isReadPermission()) return true;
        }
        return false;
    }

    private JSObject readFolder(Uri uri) {
        DocumentFile directory = DocumentFile.fromTreeUri(getContext(), uri);
        if (directory == null || !directory.canRead()) throw new IllegalStateException("Android cannot read this folder");
        JSArray files = new JSArray();
        collect(directory, "", files);
        JSObject result = new JSObject();
        result.put("uri", uri.toString());
        result.put("name", directory.getName() == null ? "Documents" : directory.getName());
        result.put("files", files);
        return result;
    }

    private void collect(DocumentFile directory, String prefix, JSArray output) {
        DocumentFile[] children = directory.listFiles();
        for (DocumentFile child : children) {
            String name = child.getName() == null ? "document" : child.getName();
            String relative = prefix.isEmpty() ? name : prefix + "/" + name;
            if (child.isDirectory()) {
                collect(child, relative, output);
            } else if (child.isFile() && isSupported(name)) {
                try (InputStream input = getContext().getContentResolver().openInputStream(child.getUri());
                     ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                    if (input == null) continue;
                    byte[] buffer = new byte[64 * 1024];
                    int count;
                    while ((count = input.read(buffer)) != -1) bytes.write(buffer, 0, count);
                    JSObject file = new JSObject();
                    file.put("name", name);
                    file.put("relativePath", relative);
                    file.put("type", child.getType() == null ? "application/octet-stream" : child.getType());
                    file.put("data", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
                    output.put(file);
                } catch (Exception ignored) { }
            }
        }
    }

    private boolean isSupported(String name) {
        String lower = name.toLowerCase(java.util.Locale.ROOT);
        return lower.endsWith(".pdf") || lower.endsWith(".docx") || lower.endsWith(".epub") ||
            lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".txt") || lower.endsWith(".log");
    }
}
