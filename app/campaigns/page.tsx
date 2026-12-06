"use client";

import AppLayout from "@/components/AppLayout";
import Link from "next/link";
import {
  Megaphone,
  MessageSquare,
  Workflow,
  FolderOpen,
  Users,
  ArrowRight,
  CheckCircle2,
} from "lucide-react";

export default function CampaignsPage() {
  return (
    <AppLayout
      title="Broadcast Campaigns"
      subtitle="Scheduled multi-recipient WhatsApp broadcasts and audience templates"
    >
      <div className="max-w-4xl mx-auto py-4 space-y-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-start gap-5">
            <div className="w-12 h-12 rounded-xl bg-[#5938F5]/10 text-[#5938F5] flex items-center justify-center shrink-0">
              <Megaphone className="w-6 h-6" />
            </div>
            <div className="space-y-2 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-xl font-bold text-slate-900 tracking-tight">
                  Scheduled Broadcast Campaigns
                </h2>
                <span className="px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                  Planned Release
                </span>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
                Bulk scheduled WhatsApp template broadcasts with audience segment throttling and opt-in compliance checks are scheduled for an upcoming release. In the meantime, your team can send live 1-to-1 media messages, trigger automated workflows, and manage agent queues across the tools below.
              </p>
            </div>
          </div>

          <div className="mt-7 pt-6 border-t border-slate-100">
            <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-4">
              Available in Your Workspace Today
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Link
                href="/inbox"
                className="p-4 rounded-xl border border-slate-200 hover:border-[#5938F5] bg-slate-50/70 hover:bg-white transition-all group"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="w-8 h-8 rounded-lg bg-[#5938F5]/10 text-[#5938F5] flex items-center justify-center">
                    <MessageSquare className="w-4 h-4" />
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#5938F5] transition-colors" />
                </div>
                <div className="font-semibold text-sm text-slate-900">Live Shared Inbox</div>
                <p className="text-xs text-slate-500 mt-1">
                  Send real WhatsApp text, templates, images, audio, video, and documents with delivery receipts.
                </p>
              </Link>

              <Link
                href="/automations"
                className="p-4 rounded-xl border border-slate-200 hover:border-[#5938F5] bg-slate-50/70 hover:bg-white transition-all group"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                    <Workflow className="w-4 h-4" />
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#5938F5] transition-colors" />
                </div>
                <div className="font-semibold text-sm text-slate-900">Visual Automation Builder</div>
                <p className="text-xs text-slate-500 mt-1">
                  Build drag-and-drop workflows with keyword triggers, business hours checks, and media replies.
                </p>
              </Link>

              <Link
                href="/media"
                className="p-4 rounded-xl border border-slate-200 hover:border-[#5938F5] bg-slate-50/70 hover:bg-white transition-all group"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                    <FolderOpen className="w-4 h-4" />
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#5938F5] transition-colors" />
                </div>
                <div className="font-semibold text-sm text-slate-900">Private Media Library</div>
                <p className="text-xs text-slate-500 mt-1">
                  Organize images, PDFs, voice clips, and videos for instant reuse across chats and automations.
                </p>
              </Link>

              <Link
                href="/team"
                className="p-4 rounded-xl border border-slate-200 hover:border-[#5938F5] bg-slate-50/70 hover:bg-white transition-all group"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="w-8 h-8 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                    <Users className="w-4 h-4" />
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#5938F5] transition-colors" />
                </div>
                <div className="font-semibold text-sm text-slate-900">Team &amp; Agent Routing</div>
                <p className="text-xs text-slate-500 mt-1">
                  Invite workspace admins and support agents and assign conversations directly in Live Inbox.
                </p>
              </Link>
            </div>
          </div>

          <div className="mt-6 p-4 rounded-xl bg-slate-50 border border-slate-200/70">
            <span className="text-xs font-semibold text-slate-800 block mb-2">
              Included in the Upcoming Broadcast Release:
            </span>
            <ul className="space-y-1.5 text-xs text-slate-600">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                Approved WhatsApp template selection with dynamic contact variables
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                Contact tag filtering, opt-in checks, and rate-limited batch dispatch
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                Real-time delivery, read, and failure breakdown per campaign
              </li>
            </ul>
          </div>
        </div>
      </div>
    </AppLayout>
  );
}
