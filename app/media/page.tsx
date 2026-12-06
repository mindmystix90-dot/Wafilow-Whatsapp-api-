"use client";

import { useCallback, useEffect, useState } from "react";
import AppLayout from "@/components/AppLayout";
import { FileText, Image as ImageIcon, Film, Music2, Upload, Trash2, Send, RefreshCw } from "lucide-react";

type Asset = { id: string; originalName: string; mimeType: string; sizeBytes: number; mediaType: string; createdAt: string; fileUrl: string };
const formatSize = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const iconFor = (type: string) => type === "image" ? ImageIcon : type === "video" ? Film : type === "audio" ? Music2 : FileText;

export default function MediaLibraryPage() {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<Asset | null>(null);
  const [recipient, setRecipient] = useState("");
  const [caption, setCaption] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/media", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load media library.");
      setAssets(data.assets || []);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load media library."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function uploadFiles(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true); setError(""); setNotice("");
    try {
      for (const file of Array.from(files)) {
        const form = new FormData(); form.append("file", file);
        const response = await fetch("/api/media", { method: "POST", body: form });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `Upload failed for ${file.name}`);
      }
      setNotice("Upload complete."); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Upload failed."); }
    finally { setUploading(false); }
  }

  async function remove(asset: Asset) {
    if (!window.confirm(`Delete "${asset.originalName}" from your media library?`)) return;
    setError(""); setNotice("");
    const response = await fetch(`/api/media/${asset.id}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) { setError(data.error || "Delete failed."); return; }
    setAssets(current => current.filter(item => item.id !== asset.id));
    setNotice("Media deleted.");
  }

  async function send() {
    if (!selected || !recipient.trim()) return;
    setSending(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/media/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assetId: selected.id, to: recipient, caption }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not send media.");
      setNotice("Media message accepted by WhatsApp."); setSelected(null); setRecipient(""); setCaption("");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not send media."); }
    finally { setSending(false); }
  }

  return <AppLayout title="Media Library" subtitle="Secure files for your workspace. Upload, preview, organize and send media through WhatsApp.">
    <div className="space-y-5 pb-20">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
        <div><h2 className="font-bold text-slate-900 dark:text-white">Workspace media</h2><p className="text-sm text-slate-500 mt-1">Images, video, audio and documents. Maximum 16 MB per file.</p></div>
        <label className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 cursor-pointer ${uploading ? "opacity-60 pointer-events-none" : ""}`}>
          {uploading ? <RefreshCw className="w-4 h-4 animate-spin"/> : <Upload className="w-4 h-4"/>}{uploading ? "Uploading…" : "Upload files"}
          <input type="file" multiple accept="image/jpeg,image/png,image/webp,video/mp4,audio/mpeg,audio/ogg,audio/mp4,application/pdf,.doc,.docx" className="hidden" disabled={uploading} onChange={e => { void uploadFiles(e.target.files); e.currentTarget.value = ""; }}/>
        </label>
      </div>
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 text-rose-700 px-4 py-3 text-sm">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700 px-4 py-3 text-sm">{notice}</div>}
      {loading ? <div className="py-16 text-center text-slate-500">Loading your media…</div> : assets.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-16 text-center"><Upload className="w-8 h-8 mx-auto text-slate-400 mb-3"/><p className="font-semibold text-slate-800 dark:text-white">Your media library is empty</p><p className="text-sm text-slate-500 mt-1">Upload a file to get started.</p></div> :
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {assets.map(asset => { const Icon = iconFor(asset.mediaType); return <article key={asset.id} className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="h-44 bg-slate-100 dark:bg-slate-800 flex items-center justify-center overflow-hidden">
              {asset.mediaType === "image" ? <img src={asset.fileUrl} alt={asset.originalName} className="w-full h-full object-contain"/> : asset.mediaType === "video" ? <video src={asset.fileUrl} controls className="w-full h-full object-contain"/> : <div className="text-center text-slate-500"><Icon className="w-10 h-10 mx-auto mb-2"/><span className="text-xs uppercase">{asset.mediaType}</span></div>}
            </div>
            <div className="p-4"><div className="font-semibold text-sm text-slate-900 dark:text-white truncate" title={asset.originalName}>{asset.originalName}</div><div className="text-xs text-slate-500 mt-1">{formatSize(asset.sizeBytes)} · {asset.mimeType}</div>
              <div className="flex gap-2 mt-4"><button onClick={() => {setSelected(asset);setError("");setNotice("");}} className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold px-3 py-2 hover:bg-indigo-700"><Send className="w-3.5 h-3.5"/> Send</button><button onClick={() => void remove(asset)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-slate-500 hover:text-rose-600" aria-label={`Delete ${asset.originalName}`}><Trash2 className="w-4 h-4"/></button></div>
            </div>
          </article>; })}
        </div>}
      {selected && <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="send-media-title">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 space-y-4">
          <div className="flex items-center justify-between"><h3 id="send-media-title" className="font-bold text-slate-900 dark:text-white">Send WhatsApp media</h3><button onClick={() => setSelected(null)} className="text-slate-500 text-xl" aria-label="Close">×</button></div>
          <p className="text-sm text-slate-500 truncate">{selected.originalName}</p>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Recipient phone number</label>
          <input value={recipient} onChange={e => setRecipient(e.target.value)} placeholder="e.g. +919876543210" className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2.5 text-sm"/>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Caption (optional)</label>
          <textarea value={caption} onChange={e => setCaption(e.target.value)} rows={3} maxLength={1024} className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2.5 text-sm"/>
          <p className="text-xs text-amber-600">WhatsApp requires an open 24-hour customer service window for this media message.</p>
          <button disabled={sending || !recipient.trim()} onClick={() => void send()} className="w-full rounded-xl bg-indigo-600 text-white py-3 text-sm font-semibold disabled:opacity-50">{sending ? "Sending…" : "Send media"}</button>
        </div>
      </div>}
    </div>
  </AppLayout>;
}
