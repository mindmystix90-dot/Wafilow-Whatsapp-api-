"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import AppLayout from "@/components/AppLayout";
import {
  Upload,
  Search,
  FolderPlus,
  Folder,
  Image as ImageIcon,
  Music,
  FileText,
  Trash2,
  Edit3,
  Download,
  HardDrive,
  Check,
  X,
  AlertTriangle,
  Loader2,
  RefreshCw,
} from "lucide-react";

interface MediaAssetItem {
  id: string;
  fileName: string;
  folder: string;
  mimeType: string;
  fileSize: number;
  mediaType: "image" | "audio" | "video" | "document";
  storageProvider: string;
  contentUrl: string;
  createdAt: string;
}

interface StorageQuota {
  usedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  percentageUsed: number;
  assetCount: number;
  planTier: string;
}

interface StorageHealth {
  provider: string;
  configured: boolean;
  isProduction: boolean;
  supportsPresignedUploads: boolean;
  setupHint: string | null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

export default function MediaLibraryPage() {
  const [assets, setAssets] = useState<MediaAssetItem[]>([]);
  const [folders, setFolders] = useState<string[]>(["General"]);
  const [quota, setQuota] = useState<StorageQuota | null>(null);
  const [storageHealth, setStorageHealth] = useState<StorageHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [folderFilter, setFolderFilter] = useState<string>("all");
  const [uploadFolder, setUploadFolder] = useState<string>("General");
  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [uploadPercent, setUploadPercent] = useState<number>(0);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editFolder, setEditFolder] = useState("General");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadMedia = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set("search", search.trim());
      if (typeFilter !== "all") qs.set("type", typeFilter);
      if (folderFilter !== "all") qs.set("folder", folderFilter);
      const res = await fetch(`/api/media?${qs.toString()}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to load media library.");
      } else {
        setAssets(data.assets || []);
        setFolders(data.folders?.length ? data.folders : ["General"]);
        setQuota(data.quota || null);
        setStorageHealth(data.storage || null);
      }
    } catch {
      setError("Network error while loading your media library.");
    } finally {
      setLoading(false);
    }
  }, [search, typeFilter, folderFilter]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadMedia();
    });
    return () => {
      active = false;
    };
  }, [loadMedia]);

  const uploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setUploading(true);
    setUploadPercent(0);
    setError(null);
    setNotice(null);

    let successCount = 0;
    const errors: string[] = [];

    const uploadSingleFile = (file: File, index: number, total: number) =>
      new Promise<{ ok: boolean; data: { success?: boolean; error?: string } }>((resolve, reject) => {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("folder", uploadFolder || "General");

        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/media", true);
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const filePct = Math.round((ev.loaded / ev.total) * 100);
            const overallPct = Math.min(99, Math.round(((index + ev.loaded / ev.total) / total) * 100));
            setUploadPercent(overallPct);
            setUploadProgress(`Uploading ${index + 1} of ${total}: ${file.name} (${filePct}%)`);
          }
        };
        xhr.onload = () => {
          try {
            const data = JSON.parse(xhr.responseText || "{}");
            resolve({ ok: xhr.status >= 200 && xhr.status < 300, data });
          } catch {
            resolve({ ok: false, data: { success: false, error: "Unexpected upload response." } });
          }
        };
        xhr.onerror = () => reject(new Error("Network upload failed"));
        xhr.send(formData);
      });

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setUploadProgress(`Uploading ${i + 1} of ${files.length}: ${file.name}`);
      try {
        const { ok, data } = await uploadSingleFile(file, i, files.length);
        if (!ok || !data.success) {
          errors.push(`${file.name}: ${data.error || "Upload failed"}`);
        } else {
          successCount++;
        }
      } catch {
        errors.push(`${file.name}: Network upload failed`);
      }
    }

    setUploadPercent(100);
    setUploading(false);
    setUploadProgress(null);

    if (successCount > 0) {
      setNotice(`Uploaded ${successCount} file${successCount === 1 ? "" : "s"} to "${uploadFolder}".`);
      await loadMedia();
    }
    if (errors.length > 0) {
      setError(errors.join(" • "));
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length) {
      uploadFiles(e.dataTransfer.files);
    }
  };

  const handleCreateFolder = () => {
    const clean = newFolderName.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 48);
    if (!clean) return;
    if (!folders.includes(clean)) {
      setFolders((prev) => [...prev, clean].sort((a, b) => a.localeCompare(b)));
    }
    setUploadFolder(clean);
    setFolderFilter(clean);
    setNewFolderName("");
    setShowNewFolder(false);
  };

  const startEdit = (asset: MediaAssetItem) => {
    setEditingId(asset.id);
    setEditName(asset.fileName);
    setEditFolder(asset.folder);
  };

  const saveEdit = async (id: string) => {
    if (!editName.trim()) return;
    try {
      const res = await fetch(`/api/media/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: editName.trim(), folder: editFolder }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to update media file.");
      } else {
        setEditingId(null);
        await loadMedia();
      }
    } catch {
      setError("Failed to save media changes.");
    }
  };

  const deleteAsset = async (id: string) => {
    setDeletingId(id);
    setError(null);
    try {
      const res = await fetch(`/api/media/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to delete media file.");
      } else {
        setAssets((prev) => prev.filter((a) => a.id !== id));
        setNotice("Media file deleted.");
        await loadMedia();
      }
    } catch {
      setError("Failed to delete media file.");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <AppLayout
      title="Media Library"
      subtitle="Private workspace images, audio, videos, and documents for WhatsApp messaging and automations"
    >
      <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Media Library</h1>
            <p className="text-sm text-slate-500 mt-1">
              Store private images, audio, videos, and documents for WhatsApp conversations and automated workflows.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setShowNewFolder((v) => !v)}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors"
            >
              <FolderPlus className="w-4 h-4 text-slate-500" />
              New Folder
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading || (storageHealth !== null && !storageHealth.configured)}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-50 transition-colors shadow-sm"
            >
              {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              Upload Media
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,audio/mpeg,audio/aac,audio/mp4,audio/ogg,video/mp4,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt"
              onChange={(e) => {
                if (e.target.files?.length) {
                  uploadFiles(e.target.files);
                  e.target.value = "";
                }
              }}
              className="hidden"
            />
          </div>
        </div>

        {/* Storage configuration warning when production cloud bucket isn't set yet */}
        {storageHealth && !storageHealth.configured && (
          <div className="flex items-start gap-3 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Cloud Media Storage Not Configured</p>
              <p className="text-amber-800 mt-0.5">{storageHealth.setupHint}</p>
            </div>
          </div>
        )}

        {/* Quota & Upload Dropzone Row */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => {
              if (!uploading && (!storageHealth || storageHealth.configured)) {
                fileInputRef.current?.click();
              }
            }}
            className={`lg:col-span-2 rounded-2xl border-2 border-dashed p-6 transition-all cursor-pointer flex flex-col sm:flex-row items-center justify-between gap-4 ${
              isDragging
                ? "border-emerald-500 bg-emerald-50/70"
                : "border-slate-200 bg-white hover:border-emerald-400 hover:bg-slate-50/50"
            }`}
          >
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                {uploading ? <Loader2 className="w-6 h-6 animate-spin" /> : <Upload className="w-6 h-6" />}
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  {uploadProgress || "Drag and drop files here, or click to browse"}
                </p>
                {uploading ? (
                  <div className="mt-2 w-60 h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-600 transition-all duration-150"
                      style={{ width: `${uploadPercent}%` }}
                    />
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 mt-1">
                    JPG, PNG, WEBP (5 MB) · MP3, AAC, M4A, OGG, MP4 (16 MB) · PDF, Office Docs (20 MB)
                  </p>
                )}
              </div>
            </div>
            <div
              className="flex items-center gap-2 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              <label className="text-xs font-medium text-slate-500">Folder:</label>
              <select
                value={uploadFolder}
                onChange={(e) => setUploadFolder(e.target.value)}
                className="text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              >
                {folders.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <HardDrive className="w-4 h-4 text-emerald-600" />
                Workspace Storage
              </div>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                {quota ? `${quota.assetCount} files` : "—"}
              </span>
            </div>
            <div className="mt-4">
              <div className="flex items-baseline justify-between text-xs mb-1.5">
                <span className="font-semibold text-slate-800 tabular-nums">
                  {quota ? formatBytes(quota.usedBytes) : "0 B"} used
                </span>
                <span className="text-slate-500 tabular-nums">
                  of {quota ? formatBytes(quota.limitBytes) : "100 MB"}
                </span>
              </div>
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-600 rounded-full transition-all"
                  style={{ width: `${Math.min(100, quota?.percentageUsed ?? 0)}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-500 mt-2">
                Files are stored privately for your workspace and delivered via authenticated links.
              </p>
            </div>
          </div>
        </div>

        {/* New Folder Inline Bar */}
        {showNewFolder && (
          <div className="flex items-center gap-2.5 p-3.5 bg-white border border-slate-200 rounded-xl">
            <Folder className="w-4 h-4 text-emerald-600 shrink-0" />
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleCreateFolder()}
              placeholder="Folder name (e.g. Product Brochures, Welcome Audio)"
              className="flex-1 text-sm text-slate-900 bg-transparent focus:outline-none"
            />
            <button
              onClick={handleCreateFolder}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700"
            >
              Create
            </button>
            <button
              onClick={() => setShowNewFolder(false)}
              className="p-1.5 text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Notifications */}
        {error && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center justify-between">
            <span>{error}</span>
            <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {notice && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center justify-between">
            <span>{notice}</span>
            <button onClick={() => setNotice(null)} className="text-emerald-600 hover:text-emerald-800">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Filter Bar */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col md:flex-row items-stretch md:items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by file name or folder..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(["all", "image", "audio", "video", "document"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTypeFilter(t)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors ${
                  typeFilter === t
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {t === "all" ? "All Types" : `${t}s`}
              </button>
            ))}
            <select
              value={folderFilter}
              onChange={(e) => setFolderFilter(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none"
            >
              <option value="all">All Folders</option>
              {folders.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
            <button
              onClick={loadMedia}
              title="Refresh"
              className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Media Grid */}
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-500">
            <Loader2 className="w-7 h-7 animate-spin text-emerald-600 mb-3" />
            <p className="text-sm">Loading media library...</p>
          </div>
        ) : assets.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 py-16 px-6 text-center">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
              <ImageIcon className="w-6 h-6" />
            </div>
            <h3 className="text-base font-semibold text-slate-900">No media files yet</h3>
            <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
              Upload images, audio clips, videos, or PDF brochures to send them directly in Live Inbox or automated WhatsApp workflows.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {assets.map((asset) => {
              const isEditing = editingId === asset.id;
              return (
                <div
                  key={asset.id}
                  className="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col hover:border-slate-300 transition-colors"
                >
                  {/* Preview Surface */}
                  <div className="h-44 bg-slate-50 border-b border-slate-100 flex items-center justify-center overflow-hidden relative p-2">
                    {asset.mediaType === "image" && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={asset.contentUrl}
                        alt={asset.fileName}
                        className="w-full h-full object-contain rounded-lg"
                        loading="lazy"
                      />
                    )}
                    {asset.mediaType === "video" && (
                      <video
                        src={asset.contentUrl}
                        controls
                        preload="metadata"
                        className="w-full h-full object-contain rounded-lg bg-black"
                      />
                    )}
                    {asset.mediaType === "audio" && (
                      <div className="w-full px-3 flex flex-col items-center gap-3">
                        <div className="w-11 h-11 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center">
                          <Music className="w-5 h-5" />
                        </div>
                        <audio src={asset.contentUrl} controls preload="metadata" className="w-full h-9" />
                      </div>
                    )}
                    {asset.mediaType === "document" && (
                      <div className="flex flex-col items-center text-slate-500 gap-2">
                        <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                          <FileText className="w-6 h-6" />
                        </div>
                        <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                          {asset.fileName.split(".").pop() || "DOC"}
                        </span>
                      </div>
                    )}
                    <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-white/90 border border-slate-200 text-[11px] font-medium text-slate-700 capitalize">
                      {asset.mediaType}
                    </span>
                  </div>

                  {/* Metadata & Actions */}
                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                    {isEditing ? (
                      <div className="space-y-2">
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                        />
                        <select
                          value={editFolder}
                          onChange={(e) => setEditFolder(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                        >
                          {folders.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => saveEdit(asset.id)}
                            className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700"
                          >
                            <Check className="w-3.5 h-3.5" /> Save
                          </button>
                          <button
                            onClick={() => setEditingId(null)}
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div>
                          <p className="text-sm font-semibold text-slate-900 truncate" title={asset.fileName}>
                            {asset.fileName}
                          </p>
                          <div className="flex items-center justify-between text-xs text-slate-500 mt-1 tabular-nums">
                            <span className="truncate">{asset.folder}</span>
                            <span>{formatBytes(asset.fileSize)}</span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                            {new Date(asset.createdAt).toLocaleDateString()}
                          </p>
                        </div>
                        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                          <a
                            href={`${asset.contentUrl}?download=1`}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-emerald-700"
                          >
                            <Download className="w-3.5 h-3.5" /> Download
                          </a>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => startEdit(asset)}
                              title="Rename or move folder"
                              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => deleteAsset(asset.id)}
                              disabled={deletingId === asset.id}
                              title="Delete file"
                              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50"
                            >
                              {deletingId === asset.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
