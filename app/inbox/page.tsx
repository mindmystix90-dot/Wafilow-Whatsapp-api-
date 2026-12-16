"use client";

import { useState, useEffect, useRef, useCallback, Suspense } from "react";
import AppLayout from "@/components/AppLayout";
import Link from "next/link";
import {
  Search,
  Send,
  CheckCheck,
  Check,
  Phone,
  AlertCircle,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  ArrowLeft,
  Info,
  X,
  ExternalLink,
  RotateCcw,
  Beaker,
  ShieldCheck,
  Paperclip,
  Image as ImageIcon,
  FileAudio,
  FileVideo,
  FileText,
  Download,
  FolderOpen,
  UserCheck,
  Mic,
  Square,
  Star,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  CalendarClock,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import ContactCrmPanel, { type CrmPanelTab } from "@/components/ContactCrmPanel";

interface TeamMemberOption {
  id: string;
  name: string | null;
  email: string;
  workspaceRole: string;
  status: string;
}

interface MediaAssetOption {
  id: string;
  fileName: string;
  mimeType: string;
  mediaType: "image" | "audio" | "video" | "document";
  fileSize: number;
  folder: string | null;
  contentUrl: string;
}

interface Conversation {
  id: string;
  conversationId?: string | null;
  name: string;
  phone: string;
  rawPhone: string;
  lastMessage: string;
  lastMessageStatus?: "sent" | "delivered" | "read" | "failed";
  lastMessageDirection?: "inbound" | "outbound";
  time: string;
  unread: number;
  isStarred?: boolean;
  tags: string[];
  lastInboundAt?: string | null;
  isWindowOpen?: boolean;
  windowExpiresAt?: string | null;
  remainingHours?: number;
  remainingMinutes?: number;
  assignedUserId?: string | null;
  assignedUserName?: string | null;
  assignedUserEmail?: string | null;
}

interface ChatMessage {
  id: string;
  wamId?: string;
  sender: "customer" | "agent";
  text: string;
  type?: string;
  time: string;
  timestamp?: string;
  status?: "sent" | "delivered" | "read" | "failed";
  errorMessage?: string;
  errorCode?: number;
  errorType?:
    | "phone_registration_required"
    | "registration"
    | "window_closed"
    | "token_expired"
    | "undeliverable"
    | "permission"
    | "general";
  mediaAssetId?: string | null;
  mediaId?: string | null;
  mediaMimeType?: string | null;
  mediaFileName?: string | null;
  mediaPreviewUrl?: string | null;
  retryMedia?: {
    file?: File | null;
    asset?: MediaAssetOption | null;
    caption: string;
  };
}

interface CustomerWindowInfo {
  isOpen: boolean;
  remainingHours: number;
  remainingMinutes: number;
  expiresAt?: string | null;
}

interface ErrorDetailsModalState {
  open: boolean;
  messageText: string;
  errorMessage: string;
  errorCode?: number;
  errorType?: string;
  phone?: string;
}

function createOptimisticMessage(text: string): ChatMessage {
  return {
    id: `temp_${Date.now()}`,
    sender: "agent",
    text,
    time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    status: "sent",
  };
}

function InboxContent() {
  const searchParams = useSearchParams();
  const contactIdParam = searchParams.get("contactId");
  const envParam = searchParams.get("environment");

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(contactIdParam || null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"all" | "unread" | "assigned" | "starred" | "archived">("all");
  const [environment, setEnvironment] = useState<"production" | "sandbox">(
    envParam === "sandbox" ? "sandbox" : "production"
  );

  const [isLoadingConversations, setIsLoadingConversations] = useState(true);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [conversationCounts, setConversationCounts] = useState<{
    all: number;
    unread: number;
    starred: number;
  }>({ all: 0, unread: 0, starred: 0 });
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<{
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  }>({ page: 1, limit: 25, total: 0, totalPages: 1, hasMore: false });
  const [isTogglingStar, setIsTogglingStar] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [customerWindow, setCustomerWindow] = useState<CustomerWindowInfo | null>(null);

  // Connection notice banner state
  const [connectionNotice, setConnectionNotice] = useState<{
    type: "registration" | "window_closed" | "token_expired" | "permission" | "general";
    title: string;
    description: string;
    actionLink?: string;
    actionLabel?: string;
    actionType?: "register" | "send_template";
  } | null>(null);

  // Detailed error modal for administrators
  const [errorModal, setErrorModal] = useState<ErrorDetailsModalState>({
    open: false,
    messageText: "",
    errorMessage: "",
  });

  // Mobile contact info drawer
  const [mobileInfoOpen, setMobileInfoOpen] = useState(false);

  // Desktop contact info panel
  const [showContactInfo, setShowContactInfo] = useState(true);
  const [crmDrawerOpen, setCrmDrawerOpen] = useState(false);
  const [crmDrawerTab, setCrmDrawerTab] = useState<CrmPanelTab>("overview");
  const [teamMembers, setTeamMembers] = useState<TeamMemberOption[]>([]);
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [isAssigningAgent, setIsAssigningAgent] = useState(false);
  const [assignmentNotice, setAssignmentNotice] = useState<string | null>(null);
  const [contactNotes, setContactNotes] = useState("Inquiry via WhatsApp Business Platform.");

  const openCrmDrawer = (tab: CrmPanelTab = "overview") => {
    setCrmDrawerTab(tab);
    setCrmDrawerOpen(true);
  };

  // Media attachment & Media Library picker state
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [stagedAsset, setStagedAsset] = useState<MediaAssetOption | null>(null);
  const [showMediaPicker, setShowMediaPicker] = useState(false);
  const [mediaAssets, setMediaAssets] = useState<MediaAssetOption[]>([]);
  const [loadingMediaAssets, setLoadingMediaAssets] = useState(false);
  const [mediaSearch, setMediaSearch] = useState("");
  const [mediaTypeFilter, setMediaTypeFilter] = useState<string>("all");
  const [mediaUploadStatus, setMediaUploadStatus] = useState<string | null>(null);
  const [mediaUploadPercent, setMediaUploadPercent] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Voice message recording state (WhatsApp-compatible OGG/MP4 only)
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceRecordingSeconds, setVoiceRecordingSeconds] = useState(0);
  const [voiceRecordingError, setVoiceRecordingError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const voiceCancelRef = useRef<boolean>(false);

  // Live Inbox AI Message Assistant (never auto-sends — agent reviews & inserts into composer)
  const [showAiAssist, setShowAiAssist] = useState(false);
  const [aiAssistLoading, setAiAssistLoading] = useState(false);
  const [aiAssistAction, setAiAssistAction] = useState<string | null>(null);
  const [aiAssistResult, setAiAssistResult] = useState<{
    suggestion: string;
    isSummary: boolean;
    action: string;
  } | null>(null);
  const [aiAssistError, setAiAssistError] = useState<string | null>(null);
  const [aiTranslateLang, setAiTranslateLang] = useState("English");

  const runAiAssistant = async (
    action:
      | "generate_reply"
      | "improve_writing"
      | "make_professional"
      | "make_friendly"
      | "make_shorter"
      | "make_detailed"
      | "translate"
      | "fix_grammar"
      | "summarize_conversation"
      | "suggest_next_response"
  ) => {
    if (!selectedId || aiAssistLoading) return;
    setAiAssistLoading(true);
    setAiAssistAction(action);
    setAiAssistError(null);
    setAiAssistResult(null);
    try {
      const res = await fetch("/api/ai/inbox-assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: selectedId,
          environment,
          action,
          draftText: inputText,
          targetLanguage: action === "translate" ? aiTranslateLang : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setAiAssistError(data.error || "AI assistant could not generate a suggestion.");
      } else {
        setAiAssistResult({
          suggestion: data.suggestion || "",
          isSummary: Boolean(data.isSummary),
          action: data.action,
        });
      }
    } catch {
      setAiAssistError("Network error contacting AI assistant.");
    } finally {
      setAiAssistLoading(false);
    }
  };

  const stopVoiceTracks = useCallback(() => {
    if (voiceTimerRef.current) {
      clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    if (voiceStreamRef.current) {
      voiceStreamRef.current.getTracks().forEach((track) => track.stop());
      voiceStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      voiceCancelRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore unmount stop errors
        }
      }
      stopVoiceTracks();
    };
  }, [stopVoiceTracks]);

  const startVoiceRecording = async () => {
    setVoiceRecordingError(null);
    if (
      typeof window === "undefined" ||
      typeof MediaRecorder === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setVoiceRecordingError(
        "Direct voice recording is not available in this browser. Attach an .ogg, .mp3, .m4a, or .aac file instead."
      );
      return;
    }

    // WhatsApp Cloud API accepts audio/ogg (Opus) and audio/mp4/aac/mpeg/amr (not audio/webm)
    const candidateFormats: Array<{ mime: string; baseMime: string; ext: string }> = [
      { mime: "audio/ogg;codecs=opus", baseMime: "audio/ogg", ext: "ogg" },
      { mime: "audio/ogg", baseMime: "audio/ogg", ext: "ogg" },
      { mime: "audio/mp4;codecs=mp4a.40.2", baseMime: "audio/mp4", ext: "m4a" },
      { mime: "audio/mp4", baseMime: "audio/mp4", ext: "m4a" },
    ];
    const supported = candidateFormats.find((f) => MediaRecorder.isTypeSupported(f.mime));
    if (!supported) {
      setVoiceRecordingError(
        "This browser cannot record WhatsApp-compatible .ogg or .m4a audio directly. Use the paperclip button to attach an .ogg, .mp3, .m4a, or .aac audio file."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];
      voiceCancelRef.current = false;

      const recorder = new MediaRecorder(stream, { mimeType: supported.mime });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          voiceChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stopVoiceTracks();
        setIsRecordingVoice(false);
        setVoiceRecordingSeconds(0);
        if (voiceCancelRef.current || voiceChunksRef.current.length === 0) {
          voiceChunksRef.current = [];
          return;
        }
        const blob = new Blob(voiceChunksRef.current, { type: supported.baseMime });
        voiceChunksRef.current = [];
        const fileName = `voice-note-${Date.now()}.${supported.ext}`;
        const recordedFile = new File([blob], fileName, { type: supported.baseMime });
        setStagedAsset(null);
        setStagedFile(recordedFile);
      };

      recorder.start();
      setIsRecordingVoice(true);
      setVoiceRecordingSeconds(0);
      voiceTimerRef.current = setInterval(() => {
        setVoiceRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch {
      stopVoiceTracks();
      setIsRecordingVoice(false);
      setVoiceRecordingError(
        "Microphone access was denied or unavailable. Enable microphone permissions or attach an audio file."
      );
    }
  };

  const stopVoiceRecording = (cancel = false) => {
    voiceCancelRef.current = cancel;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    } else {
      stopVoiceTracks();
      setIsRecordingVoice(false);
      setVoiceRecordingSeconds(0);
    }
  };

  // New Chat modal state
  const [showNewChat, setShowNewChat] = useState(false);
  const [newChatNumber, setNewChatNumber] = useState("");
  const [isStartingChat, setIsStartingChat] = useState(false);
  const [newChatError, setNewChatError] = useState<string | null>(null);

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isNearBottomRef = useRef<boolean>(true);

  // Smart scroll handling: only auto-scroll if near bottom
  const handleScroll = () => {
    if (!messagesContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = messagesContainerRef.current;
    // User is considered near bottom if within 120px of the bottom
    isNearBottomRef.current = scrollHeight - scrollTop - clientHeight < 120;
  };

  const scrollToBottom = (force = false) => {
    if (!messagesContainerRef.current) return;
    if (force || isNearBottomRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    }
  };

  // Adjust textarea height automatically up to 120px
  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 120)}px`;
    }
  };

  // Load workspace team members for real assignment & filtering
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/team", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && data.success && Array.isArray(data.members)) {
          setTeamMembers(data.members.filter((m: TeamMemberOption) => m.status !== "suspended"));
        }
      } catch {
        // Non-blocking
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadMediaLibrary = useCallback(async () => {
    setLoadingMediaAssets(true);
    try {
      const res = await fetch("/api/media?limit=60", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.assets)) {
          setMediaAssets(data.assets);
        }
      }
    } catch {
      // Non-blocking
    } finally {
      setLoadingMediaAssets(false);
    }
  }, []);

  // 1. Fetch Conversations from Database for current environment, tab, search, assignee & page
  const fetchConversations = useCallback(
    async (isInitial = false) => {
      if (isInitial) {
        setIsLoadingConversations(true);
      }
      try {
        const params = new URLSearchParams({
          environment,
          page: String(page),
          limit: "25",
        });
        if (agentFilter && agentFilter !== "all") {
          params.set("assignedTo", agentFilter);
        }
        if (activeTab && activeTab !== "all" && activeTab !== "assigned") {
          params.set("tab", activeTab);
        }
        if (searchQuery.trim()) {
          params.set("search", searchQuery.trim());
        }
        const res = await fetch(`/api/whatsapp/conversations?${params.toString()}`, {
          cache: "no-store",
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.success) {
          setConversationsError(
            data?.error ||
              (res.status === 401
                ? "Your session expired. Please sign in again."
                : "Unable to load conversations from the server. Please try again.")
          );
          return;
        }

        setConversationsError(null);
        const list: Conversation[] = Array.isArray(data.conversations) ? data.conversations : [];
        setConversations(list);
        if (data.counts) {
          setConversationCounts({
            all: Number(data.counts.all ?? list.length),
            unread: Number(data.counts.unread ?? 0),
            starred: Number(data.counts.starred ?? 0),
          });
        } else {
          setConversationCounts({
            all: list.length,
            unread: list.filter((c) => c.unread > 0).length,
            starred: list.filter((c) => c.isStarred || c.tags?.includes("Starred")).length,
          });
        }
        if (data.pagination) {
          setPagination({
            page: Number(data.pagination.page ?? page),
            limit: Number(data.pagination.limit ?? 25),
            total: Number(data.pagination.total ?? list.length),
            totalPages: Number(data.pagination.totalPages ?? 1),
            hasMore: Boolean(data.pagination.hasMore),
          });
        }

        if (isInitial && list.length > 0) {
          // On desktop, auto-select first conversation
          if (typeof window !== "undefined" && window.innerWidth >= 768) {
            setSelectedId((curr) => curr || list[0].id);
          }
        }
      } catch (err) {
        console.error("Error fetching conversations:", err);
        setConversationsError("Network error while loading conversations. Check your connection and retry.");
      } finally {
        if (isInitial) setIsLoadingConversations(false);
      }
    },
    [environment, agentFilter, activeTab, searchQuery, page]
  );

  // 2. Fetch Messages for Selected Conversation in current environment
  const fetchMessages = useCallback(async (contactId: string, isInitial = false) => {
    try {
      const res = await fetch(
        `/api/whatsapp/messages?contactId=${encodeURIComponent(contactId)}&environment=${environment}`,
        { cache: "no-store" }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setMessagesError(
          data?.error || "Unable to load messages for this conversation. Please try again."
        );
        return;
      }

      setMessagesError(null);
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      if (data.customerWindow) {
        setCustomerWindow(data.customerWindow);
      }
      if (isInitial) {
        // Force scroll to bottom on initial load
        setTimeout(() => scrollToBottom(true), 50);
      } else {
        scrollToBottom(false);
      }
    } catch (err) {
      console.error("Error fetching messages:", err);
      setMessagesError("Network error while loading messages. Please retry.");
    } finally {
      if (isInitial) setIsLoadingMessages(false);
    }
  }, [environment]);

  // Initial load or environment change
  useEffect(() => {
    const timer = setTimeout(() => {
      fetchConversations(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchConversations]);

  // Load messages when selectedId or environment changes
  useEffect(() => {
    if (!selectedId) return;
    const timer = setTimeout(() => {
      setConnectionNotice(null);
      setCustomerWindow(null);
      setIsLoadingMessages(true);
      fetchMessages(selectedId, true);
    }, 0);
    return () => clearTimeout(timer);
  }, [selectedId, fetchMessages]);

  // Derive authoritative active window: uses detailed messages window, or falls back to conversation summary
  const activeConv = conversations.find((c) => c.id === selectedId);
  const activeWindow: CustomerWindowInfo | null =
    customerWindow ||
    (activeConv && activeConv.isWindowOpen !== undefined
      ? {
          isOpen: Boolean(activeConv.isWindowOpen),
          remainingHours: activeConv.remainingHours || 0,
          remainingMinutes: activeConv.remainingMinutes || 0,
          expiresAt: activeConv.windowExpiresAt,
        }
      : null);

  // Poll for live messages every 4 seconds
  useEffect(() => {
    const interval = setInterval(() => {
      fetchConversations(false);
      if (selectedId) {
        fetchMessages(selectedId, false);
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [selectedId, fetchConversations, fetchMessages]);

  // Helper to diagnose and surface connection-level errors cleanly
  const processErrorNotice = (errorCode?: number, errorType?: string) => {
    if (
      errorCode === 133010 ||
      errorType === "phone_registration_required" ||
      errorType === "registration"
    ) {
      setConnectionNotice({
        type: "registration",
        title: "Phone Number Registration Required",
        description:
          "This WhatsApp phone number is not registered yet. Complete your 6-digit two-step verification PIN registration in Settings to enable messaging.",
        actionLink: "/settings?tab=production&action=register",
        actionLabel: "Register PIN in Settings",
        actionType: "register",
      });
    } else if (
      errorCode === 131047 ||
      errorCode === 131030 ||
      errorType === "window_closed"
    ) {
      setConnectionNotice({
        type: "window_closed",
        title: "24-Hour Customer Window Expired",
        description:
          "More than 24 hours have passed since the customer's last reply. Outside this window, WhatsApp requires sending an approved Template (e.g. 'hello_world') to re-open the conversation.",
        actionType: "send_template",
        actionLabel: "Send 'hello_world' Template",
      });
    } else if (errorCode === 190 || errorType === "token_expired") {
      setConnectionNotice({
        type: "token_expired",
        title: "WhatsApp Connection Expired",
        description:
          "Your WhatsApp connection authorization has expired. Reconnect WhatsApp or update your credentials in Settings.",
        actionLink: "/settings",
        actionLabel: "Reconnect WhatsApp",
      });
    } else if (errorCode === 200 || errorCode === 10 || errorType === "permission") {
      setConnectionNotice({
        type: "permission",
        title: "WhatsApp Permissions Required",
        description:
          "Your WhatsApp connection is missing required messaging permissions. Reconnect WhatsApp in Settings to restore access.",
        actionLink: "/settings",
        actionLabel: "Review Connection",
      });
    }
  };

  // Dispatch approved Template message (re-opens customer service window)
  const handleSendTemplate = async (templateName = "hello_world") => {
    if (!selectedId || isSending) return;

    setIsSending(true);

    const optimisticMsg = createOptimisticMessage(`Template: ${templateName}`);
    optimisticMsg.type = "template";
    const tempId = optimisticMsg.id;

    setMessages((prev) => [...prev, optimisticMsg]);
    setTimeout(() => scrollToBottom(true), 30);

    try {
      const res = await fetch("/api/whatsapp/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: selectedId,
          type: "template",
          template: {
            name: templateName,
            language: { code: "en_US" },
          },
          environment,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        processErrorNotice(data.errorCode, data.errorType);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempId
              ? {
                  ...m,
                  status: "failed",
                  errorMessage: data.error || "Delivery failed",
                  errorCode: data.errorCode,
                  errorType: data.errorType,
                }
              : m
          )
        );
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.id === tempId ? { ...data.message } : m))
        );
        setConnectionNotice(null);
        fetchConversations(false);
        if (selectedId) fetchMessages(selectedId, false);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? { ...m, status: "failed", errorMessage: `Network error: ${msg}` }
            : m
        )
      );
    } finally {
      setIsSending(false);
    }
  };

  // Assign or unassign active conversation to a real workspace member
  const handleAssignAgent = async (nextUserId: string) => {
    if (!selectedId || isAssigningAgent) return;
    setIsAssigningAgent(true);
    setAssignmentNotice(null);
    try {
      const res = await fetch("/api/whatsapp/conversations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: selectedId,
          assignedUserId: nextUserId || null,
          environment,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === selectedId
              ? {
                  ...c,
                  assignedUserId: data.conversation?.assignedUserId ?? null,
                  assignedUserName: data.conversation?.assignedUserName ?? null,
                  assignedUserEmail: data.conversation?.assignedUserEmail ?? null,
                }
              : c
          )
        );
        setAssignmentNotice(nextUserId ? "Assigned" : "Unassigned");
        setTimeout(() => setAssignmentNotice(null), 2000);
      } else {
        setAssignmentNotice(data.error || "Assignment failed");
      }
    } catch {
      setAssignmentNotice("Network error");
    } finally {
      setIsAssigningAgent(false);
    }
  };

  // Toggle Starred flag for the active conversation
  const handleToggleStar = async (conv: Conversation) => {
    if (isTogglingStar) return;
    const currentlyStarred = Boolean(conv.isStarred || conv.tags?.some((t) => t.toLowerCase() === "starred"));
    const nextStarred = !currentlyStarred;
    setIsTogglingStar(true);
    try {
      const res = await fetch("/api/whatsapp/conversations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: conv.id,
          starred: nextStarred,
          environment,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conv.id
              ? {
                  ...c,
                  isStarred: nextStarred,
                  tags: Array.isArray(data.tags) ? data.tags : c.tags,
                }
              : c
          )
        );
        fetchConversations(false);
      }
    } catch {
      // Non-blocking
    } finally {
      setIsTogglingStar(false);
    }
  };

  // Select a conversation and mark its unread inbound messages as read
  const handleSelectConversation = (conv: Conversation) => {
    setSelectedId(conv.id);
    setMessagesError(null);
    setAiAssistResult(null);
    setAiAssistError(null);
    if (conv.unread > 0) {
      setConversations((prev) =>
        prev.map((c) => (c.id === conv.id ? { ...c, unread: 0 } : c))
      );
      setConversationCounts((prev) => ({
        ...prev,
        unread: Math.max(0, prev.unread - 1),
      }));
      fetch("/api/whatsapp/conversations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: conv.id,
          markRead: true,
          environment,
        }),
      }).catch(() => {});
    }
  };

  // Helper for multipart XHR upload with real byte-level progress reporting
  const postMultipartWithProgress = (
    url: string,
    formData: FormData,
    onProgress: (percent: number) => void
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      };
      xhr.onload = () => {
        onProgress(100);
        try {
          const parsed = JSON.parse(xhr.responseText || "{}");
          resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data: parsed });
        } catch {
          resolve({
            ok: false,
            status: xhr.status,
            data: { success: false, error: "Unexpected response while sending media." },
          });
        }
      };
      xhr.onerror = () => reject(new Error("Network error while uploading media."));
      xhr.send(formData);
    });
  };

  // Send staged media (either direct file upload or Media Library asset)
  const handleSendMedia = async (retryPayload?: {
    file?: File | null;
    asset?: MediaAssetOption | null;
    caption: string;
  }) => {
    const targetFile = retryPayload ? retryPayload.file || null : stagedFile;
    const targetAsset = retryPayload ? retryPayload.asset || null : stagedAsset;
    if (!selectedId || isSending || (!targetFile && !targetAsset)) return;

    if (activeWindow && !activeWindow.isOpen) {
      processErrorNotice(131047, "window_closed");
      return;
    }

    const caption = retryPayload ? retryPayload.caption : inputText.trim();
    const label =
      caption ||
      targetAsset?.fileName ||
      targetFile?.name ||
      "[Media attachment]";
    const mediaTypeGuess =
      targetAsset?.mediaType ||
      (targetFile?.type.startsWith("image/")
        ? "image"
        : targetFile?.type.startsWith("audio/")
        ? "audio"
        : targetFile?.type.startsWith("video/")
        ? "video"
        : "document");

    setIsSending(true);
    setMediaUploadPercent(targetFile ? 5 : null);
    setMediaUploadStatus(targetFile ? "Uploading media (5%)..." : "Sending media via WhatsApp...");

    const optimisticMsg: ChatMessage = {
      ...createOptimisticMessage(label),
      type: mediaTypeGuess,
      mediaFileName: targetAsset?.fileName || targetFile?.name || null,
      mediaPreviewUrl: targetAsset?.contentUrl || null,
      retryMedia: { file: targetFile, asset: targetAsset, caption },
    };
    const tempId = optimisticMsg.id;
    setMessages((prev) => [...prev, optimisticMsg]);
    if (!retryPayload) {
      setInputText("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";
    }
    setTimeout(() => scrollToBottom(true), 30);

    try {
      let ok = false;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let data: any = {};

      if (targetFile) {
        const formData = new FormData();
        formData.append("contactId", selectedId);
        formData.append("environment", environment);
        formData.append("caption", caption);
        formData.append("file", targetFile);
        const xhrRes = await postMultipartWithProgress("/api/whatsapp/messages", formData, (pct) => {
          setMediaUploadPercent(pct);
          setMediaUploadStatus(pct < 100 ? `Uploading media (${pct}%)...` : "Delivering via WhatsApp...");
        });
        ok = xhrRes.ok;
        data = xhrRes.data;
      } else {
        const res = await fetch("/api/whatsapp/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contactId: selectedId,
            type: targetAsset!.mediaType,
            mediaAssetId: targetAsset!.id,
            caption,
            environment,
          }),
        });
        ok = res.ok;
        data = await res.json();
      }

      if (!ok || !data.success) {
        processErrorNotice(data.errorCode, data.errorType);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempId
              ? {
                  ...m,
                  status: "failed",
                  errorMessage: data.error || "Media delivery failed",
                  errorCode: data.errorCode,
                  errorType: data.errorType,
                }
              : m
          )
        );
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.id === tempId ? { ...data.message } : m))
        );
        if (!retryPayload) {
          setStagedFile(null);
          setStagedAsset(null);
        }
        fetchConversations(false);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? { ...m, status: "failed", errorMessage: `Network error: ${msg}` }
            : m
        )
      );
    } finally {
      setIsSending(false);
      setMediaUploadStatus(null);
      setMediaUploadPercent(null);
    }
  };

  // 3. Send Message via Real WhatsApp Cloud API (text or staged media)
  const handleSendMessage = async (e?: React.FormEvent, overrideText?: string) => {
    if (e) e.preventDefault();
    if (!overrideText && (stagedFile || stagedAsset)) {
      await handleSendMedia();
      return;
    }

    const textToSend = (overrideText ?? inputText).trim();
    if (!textToSend || !selectedId || isSending) return;

    // Block free-form text if 24-hour window has expired
    if (activeWindow && !activeWindow.isOpen) {
      processErrorNotice(131047, "window_closed");
      return;
    }

    setIsSending(true);

    // Optimistic message bubble
    const optimisticMsg = createOptimisticMessage(textToSend);
    const tempId = optimisticMsg.id;

    setMessages((prev) => [...prev, optimisticMsg]);
    if (!overrideText) {
      setInputText("");
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
    }

    setTimeout(() => scrollToBottom(true), 30);

    try {
      const res = await fetch("/api/whatsapp/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: selectedId,
          type: "text",
          text: textToSend,
          environment,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        processErrorNotice(data.errorCode, data.errorType);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempId
              ? {
                  ...m,
                  status: "failed",
                  errorMessage: data.error || "Delivery failed",
                  errorCode: data.errorCode,
                  errorType: data.errorType,
                }
              : m
          )
        );
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.id === tempId ? { ...data.message } : m))
        );
        fetchConversations(false);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? { ...m, status: "failed", errorMessage: `Network error: ${msg}` }
            : m
        )
      );
    } finally {
      setIsSending(false);
    }
  };

  // Safe intelligent retry for failed messages - NEVER blindly retries permanent failures
  const handleRetry = (
    msgText: string,
    failedMsgId: string,
    errorCode?: number,
    errorType?: string,
    retryMedia?: ChatMessage["retryMedia"]
  ) => {
    if (errorCode === 131047 || errorCode === 131030 || errorType === "window_closed") {
      // The 24h window is closed - sending text/media will fail again; send an approved template instead!
      setMessages((prev) => prev.filter((m) => m.id !== failedMsgId));
      handleSendTemplate("hello_world");
      return;
    }

    if (
      errorCode === 133010 ||
      errorType === "phone_registration_required" ||
      errorType === "registration"
    ) {
      // Phone is unregistered - retrying will fail; route to PIN registration
      processErrorNotice(133010, "phone_registration_required");
      return;
    }

    // Remove the failed bubble and retry cleanly (supports both text and media)
    setMessages((prev) => prev.filter((m) => m.id !== failedMsgId));
    if (retryMedia && (retryMedia.file || retryMedia.asset)) {
      void handleSendMedia(retryMedia);
      return;
    }
    handleSendMessage(undefined, msgText);
  };

  // Start new chat with validated phone
  const handleStartNewChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChatNumber.trim()) return;

    setIsStartingChat(true);
    setNewChatError(null);

    try {
      const res = await fetch("/api/whatsapp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: newChatNumber.trim(),
          messageType: "template",
          environment,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setNewChatError(data.error || "Failed to initiate conversation with this number.");
      } else {
        setShowNewChat(false);
        setNewChatNumber("");
        await fetchConversations(true);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error";
      setNewChatError(`Network error: ${msg}`);
    } finally {
      setIsStartingChat(false);
    }
  };

  const filteredConversations = conversations.filter((c) => {
    const matchesSearch =
      c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.phone.includes(searchQuery);

    if (activeTab === "unread") return matchesSearch && c.unread > 0;
    if (activeTab === "starred") return matchesSearch && c.tags?.includes("Starred");
    if (activeTab === "archived") return matchesSearch && c.tags?.includes("Archived");
    return matchesSearch;
  });

  return (
    <AppLayout
      title="Live Inbox"
      subtitle="Real-time multi-agent WhatsApp Business conversation management"
      hideMobileBottomNav={Boolean(selectedId)}
      hideMobileHeader={Boolean(selectedId)}
      noMainPadding={Boolean(selectedId)}
      action={
        <div className="flex items-center gap-2">
          <button
            onClick={() => fetchConversations(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold transition-all shadow-xs cursor-pointer"
            title="Refresh conversations"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Sync</span>
          </button>
          <button
            onClick={() => setShowNewChat(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold transition-all shadow-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Chat</span>
          </button>
        </div>
      }
    >
      {/* 
        Responsive Container:
        - Mobile with active conversation: Full viewport height (100dvh), 0 margins
        - Desktop: Elegant card with borders and calc height
      */}
      <div
        className={`w-full ${
          selectedId
            ? "h-[100dvh] md:h-[calc(100vh-210px)] md:min-h-[580px]"
            : "h-[calc(100vh-140px)] md:h-[calc(100vh-210px)] md:min-h-[580px]"
        } md:border md:border-slate-200/80 md:dark:border-slate-800/80 md:rounded-2xl bg-white dark:bg-[#0b0f19] md:shadow-sm overflow-hidden flex flex-col md:flex-row`}
      >
        {/* ===================== LEFT PANE: CONVERSATION LIST ===================== */}
        <div
          className={`w-full md:w-80 lg:w-96 border-r border-slate-200/80 dark:border-slate-800/80 flex flex-col h-full bg-slate-50/50 dark:bg-[#0e1424] ${
            selectedId ? "hidden md:flex" : "flex"
          }`}
        >
          {/* Mobile Header when in List View */}
          <div className="md:hidden p-3.5 border-b border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#111827] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-[#5938F5] text-white font-extrabold flex items-center justify-center text-sm shadow-xs">
                W
              </div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                WhatsApp Chats
              </h2>
            </div>
            <button
              onClick={() => setShowNewChat(true)}
              className="p-2 rounded-xl bg-[#5938F5] text-white text-xs font-semibold shadow-xs flex items-center gap-1"
            >
              <Plus className="w-4 h-4" />
              <span>New</span>
            </button>
          </div>

          {/* Search & Tabs */}
          <div className="p-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#111827] space-y-2.5">
            {/* Environment Selector Segmented Control */}
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold">
              <button
                type="button"
                onClick={() => {
                  if (environment !== "production") {
                    setEnvironment("production");
                    setPage(1);
                    setSelectedId(null);
                    setMessages([]);
                    setMessagesError(null);
                  }
                }}
                className={`py-1.5 px-2 rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer text-[11px] ${
                  environment === "production"
                    ? "bg-white dark:bg-[#111827] text-[#5938F5] dark:text-violet-400 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span>Production</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (environment !== "sandbox") {
                    setEnvironment("sandbox");
                    setPage(1);
                    setSelectedId(null);
                    setMessages([]);
                    setMessagesError(null);
                  }
                }}
                className={`py-1.5 px-2 rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer text-[11px] ${
                  environment === "sandbox"
                    ? "bg-amber-500 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
                }`}
              >
                <Beaker className="w-3.5 h-3.5" />
                <span>Sandbox Test</span>
              </button>
            </div>

            {/* Filter Pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none text-xs">
              <button
                onClick={() => {
                  setActiveTab("all");
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-full font-semibold whitespace-nowrap transition-all cursor-pointer ${
                  activeTab === "all"
                    ? "bg-[#5938F5] text-white shadow-xs"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200"
                }`}
              >
                All ({conversationCounts.all})
              </button>
              <button
                onClick={() => {
                  setActiveTab("unread");
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-full font-semibold whitespace-nowrap transition-all cursor-pointer ${
                  activeTab === "unread"
                    ? "bg-[#5938F5] text-white shadow-xs"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200"
                }`}
              >
                Unread ({conversationCounts.unread})
              </button>
              <button
                onClick={() => {
                  setActiveTab("starred");
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-full font-semibold whitespace-nowrap transition-all cursor-pointer ${
                  activeTab === "starred"
                    ? "bg-[#5938F5] text-white shadow-xs"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200"
                }`}
              >
                Starred{conversationCounts.starred > 0 ? ` (${conversationCounts.starred})` : ""}
              </button>
            </div>

            {/* Search Box & Agent Assignment Filter */}
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search chats by name or phone..."
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#5938F5]/20 focus:border-[#5938F5]"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <select
                  value={agentFilter}
                  onChange={(e) => {
                    setAgentFilter(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Filter conversations by assigned agent"
                  className="flex-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-[#5938F5]"
                >
                  <option value="all">All Assignees</option>
                  <option value="me">Assigned to Me</option>
                  <option value="unassigned">Unassigned</option>
                  {teamMembers.map((tm) => (
                    <option key={tm.id} value={tm.id}>
                      {tm.name || tm.email}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Inline refresh error banner when cached conversations exist */}
          {conversationsError && conversations.length > 0 && (
            <div className="px-3 py-2 bg-rose-50 dark:bg-rose-950/40 border-b border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-[11px] flex items-center justify-between gap-2">
              <span className="truncate">{conversationsError}</span>
              <button
                type="button"
                onClick={() => fetchConversations(true)}
                className="font-semibold underline shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {/* Conversation items list */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
            {isLoadingConversations ? (
              <div className="p-8 text-center text-slate-400 flex flex-col items-center justify-center h-full">
                <Loader2 className="w-6 h-6 animate-spin text-[#5938F5] mb-2" />
                <span className="text-xs">Loading WhatsApp chats...</span>
              </div>
            ) : conversationsError && conversations.length === 0 ? (
              <div className="p-6 text-center flex flex-col items-center justify-center h-full space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 flex items-center justify-center text-rose-600">
                  <AlertCircle className="w-6 h-6" />
                </div>
                <div className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  Unable to Load Conversations
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-[240px] leading-relaxed">
                  {conversationsError}
                </p>
                <button
                  type="button"
                  onClick={() => fetchConversations(true)}
                  className="mt-1 inline-flex items-center gap-1.5 py-2 px-4 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold shadow-xs transition-all cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : filteredConversations.length === 0 ? (
              <div className="p-6 text-center text-slate-500 dark:text-slate-400 flex flex-col items-center justify-center h-full space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400">
                  <MessageSquare className="w-6 h-6" />
                </div>
                <div className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  No Conversations
                </div>
                <p className="text-xs text-slate-400 max-w-[220px] leading-relaxed">
                  {searchQuery.trim() || activeTab !== "all" || agentFilter !== "all"
                    ? "No conversations match your current search or filter."
                    : "Incoming WhatsApp messages or outbound template pings will appear here."}
                </p>
                <button
                  onClick={() => setShowNewChat(true)}
                  className="mt-2 py-2 px-4 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold shadow-xs transition-all cursor-pointer"
                >
                  Start New Chat
                </button>
              </div>
            ) : (
              filteredConversations.map((c) => {
                const isSelected = c.id === selectedId;
                const starred = Boolean(c.isStarred || c.tags?.some((t) => t.toLowerCase() === "starred"));
                return (
                  <button
                    key={c.id}
                    onClick={() => handleSelectConversation(c)}
                    className={`w-full text-left p-3.5 flex items-start gap-3 transition-all cursor-pointer ${
                      isSelected
                        ? "bg-slate-100/90 dark:bg-[#1a233b] border-l-4 border-[#5938F5]"
                        : "hover:bg-slate-100/60 dark:hover:bg-slate-800/40"
                    }`}
                  >
                    <div className="relative shrink-0">
                      <div className="w-11 h-11 rounded-full bg-gradient-to-tr from-slate-900 via-slate-800 to-[#5938F5] text-white font-bold flex items-center justify-center text-xs shadow-xs">
                        {c.name ? c.name[0]?.toUpperCase() : "W"}
                      </div>
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-[#0e1424] absolute bottom-0 right-0" />
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-xs sm:text-sm truncate text-slate-900 dark:text-white flex items-center gap-1">
                          <span className="truncate">{c.name}</span>
                          {starred && (
                            <Star className="w-3 h-3 text-amber-500 fill-amber-400 shrink-0" />
                          )}
                        </span>
                        <span className="text-[10px] text-slate-400 shrink-0 font-medium ml-2">
                          {c.time}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5 flex items-center gap-1">
                        {c.lastMessageDirection === "outbound" && (
                          <span className="text-[10px] text-[#5938F5] font-semibold">You:</span>
                        )}
                        <span className="truncate">{c.lastMessage}</span>
                      </div>
                      <div className="flex items-center justify-between mt-1 gap-2">
                        <span className="text-[10px] font-mono text-slate-400 truncate">
                          {c.phone}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {c.assignedUserId && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 truncate max-w-[90px]">
                              {c.assignedUserName || c.assignedUserEmail?.split("@")[0]}
                            </span>
                          )}
                          {c.unread > 0 && (
                            <span className="min-w-4 h-4 px-1 rounded-full bg-[#5938F5] text-white text-[10px] font-bold flex items-center justify-center">
                              {c.unread}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Pagination Footer */}
          {pagination.totalPages > 1 && (
            <div className="px-3 py-2 border-t border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#111827] flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>
              <span className="font-medium tabular-nums">
                Page {pagination.page} of {pagination.totalPages} ({pagination.total})
              </span>
              <button
                type="button"
                disabled={!pagination.hasMore}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* ===================== CENTER PANE: ACTIVE CHAT CONVERSATION ===================== */}
        <div
          className={`flex-1 flex flex-col h-full bg-[#f8fafc] dark:bg-[#0b0f19] ${
            !selectedId ? "hidden md:flex" : "flex"
          }`}
        >
          {activeConv ? (
            <>
              {/* 1. WHATSAPP FIXED CHAT HEADER */}
              <div className="h-14 sm:h-16 px-3 sm:px-4 border-b border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#111827] flex items-center justify-between shrink-0 z-10 shadow-xs">
                <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                  {/* Mobile Back Button (Returns to chat list) */}
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    aria-label="Back to conversations"
                    className="md:hidden p-2 -ml-1 rounded-full text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>

                  {/* Contact Avatar */}
                  <div className="relative shrink-0">
                    <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-gradient-to-tr from-slate-900 via-slate-800 to-[#5938F5] text-white font-bold flex items-center justify-center text-xs shadow-xs">
                      {activeConv.name ? activeConv.name[0]?.toUpperCase() : "W"}
                    </div>
                    <span
                      title="WhatsApp Connected"
                      className="w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-[#111827] absolute bottom-0 right-0"
                    />
                  </div>

                  {/* Contact Name & Phone (Click to open full CRM Profile) */}
                  <button
                    type="button"
                    onClick={() => openCrmDrawer("overview")}
                    title="Open CRM Profile, Reminders & Notes"
                    className="min-w-0 text-left group cursor-pointer focus:outline-none"
                  >
                    <h3 className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white group-hover:text-[#5938F5] dark:group-hover:text-indigo-400 transition-colors truncate max-w-[170px] sm:max-w-xs">
                      {activeConv.name}
                    </h3>
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-400 font-mono leading-none mt-0.5 flex-wrap">
                      <span className="truncate">{activeConv.phone}</span>
                      <span className="text-emerald-600 dark:text-emerald-400 text-[10px] font-sans font-semibold">
                        • WhatsApp
                      </span>
                      {activeWindow ? (
                        activeWindow.isOpen ? (
                          <span
                            title={`Customer Care Window open. Free-form text allowed for ${activeWindow.remainingHours}h ${activeWindow.remainingMinutes}m.`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            <span>24h Window: Open ({activeWindow.remainingHours}h {activeWindow.remainingMinutes}m left)</span>
                          </span>
                        ) : (
                          <span
                            title="More than 24h have passed since customer's last reply. WhatsApp requires approved Templates only."
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                            <span>24h Window: Closed (Template Required)</span>
                          </span>
                        )
                      ) : null}
                    </div>
                  </button>
                </div>

                {/* Right Action Icons (Star, call & info triggers) */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={isTogglingStar}
                    onClick={() => handleToggleStar(activeConv)}
                    aria-label={
                      activeConv.isStarred || activeConv.tags?.some((t) => t.toLowerCase() === "starred")
                        ? "Unstar Conversation"
                        : "Star Conversation"
                    }
                    title={
                      activeConv.isStarred || activeConv.tags?.some((t) => t.toLowerCase() === "starred")
                        ? "Remove from Starred"
                        : "Star conversation"
                    }
                    className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Star
                      className={`w-4 h-4 ${
                        activeConv.isStarred || activeConv.tags?.some((t) => t.toLowerCase() === "starred")
                          ? "text-amber-500 fill-amber-400"
                          : ""
                      }`}
                    />
                  </button>
                  <a
                    href={`tel:${activeConv.rawPhone}`}
                    aria-label="Call Contact"
                    className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    <Phone className="w-4 h-4" />
                  </a>
                  <button
                    type="button"
                    onClick={() => openCrmDrawer("reminders")}
                    title="Create Reminder or Schedule Follow-up"
                    aria-label="Create Reminder or Schedule Follow-up"
                    className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <CalendarClock className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openCrmDrawer("overview")}
                    aria-label="Open Contact CRM Profile"
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer hidden sm:inline-flex items-center gap-1"
                  >
                    CRM
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.innerWidth < 1280) {
                        setMobileInfoOpen(true);
                      } else {
                        setShowContactInfo(!showContactInfo);
                      }
                    }}
                    aria-label="Contact Information"
                    className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <Info className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Active Environment Banner */}
              {environment === "sandbox" ? (
                <div className="px-3.5 py-1.5 bg-amber-500/10 border-b border-amber-500/20 text-amber-900 dark:text-amber-200 text-xs flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1.5 font-medium truncate">
                    <Beaker className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span className="truncate">
                      <strong>SANDBOX TEST MODE:</strong> Using Sandbox test phone number. Real production customers will not receive these messages.
                    </span>
                  </div>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500 text-white uppercase shrink-0">
                    Sandbox
                  </span>
                </div>
              ) : (
                <div className="px-3.5 py-1 bg-slate-100/70 dark:bg-slate-900/60 border-b border-slate-200/60 dark:border-slate-800/60 text-slate-600 dark:text-slate-400 text-[11px] flex items-center justify-between shrink-0">
                  <span className="flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <strong>PRODUCTION MODE:</strong> Real customer WhatsApp business channel
                  </span>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                    LIVE
                  </span>
                </div>
              )}

              {/* Dismissible Connection Notice Banner (For 133010, 131047, 131030, etc.) */}
              {connectionNotice && (
                <div className="px-4 py-2.5 bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200 text-xs flex items-center justify-between gap-3 animate-in fade-in duration-150">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="truncate">
                      <strong className="font-semibold">{connectionNotice.title}:</strong>{" "}
                      <span className="text-[11px]">{connectionNotice.description}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {connectionNotice.actionType === "send_template" ? (
                      <button
                        type="button"
                        onClick={() => handleSendTemplate("hello_world")}
                        disabled={isSending}
                        className="px-2.5 py-1 rounded-lg bg-[#5938F5] hover:bg-[#4d2ee0] text-white font-semibold text-[10px] whitespace-nowrap transition-colors cursor-pointer shadow-xs"
                      >
                        {isSending ? "Sending..." : connectionNotice.actionLabel || "Send Template"}
                      </button>
                    ) : connectionNotice.actionLink ? (
                      <Link
                        href={connectionNotice.actionLink}
                        className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-[10px] whitespace-nowrap transition-colors"
                      >
                        {connectionNotice.actionLabel || "Resolve"}
                      </Link>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setConnectionNotice(null)}
                      className="p-1 rounded-md text-amber-700 hover:text-amber-900 dark:hover:text-amber-100"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* 2. MESSAGE HISTORY (WHATSAPP CONVERSATION LAYOUT) */}
              <div
                ref={messagesContainerRef}
                onScroll={handleScroll}
                className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3 bg-[radial-gradient(#e2e8f0_1px,transparent_1px)] dark:bg-[radial-gradient(#1e293b_1px,transparent_1px)] [background-size:16px_16px]"
              >
                {isLoadingMessages ? (
                  <div className="py-20 text-center flex flex-col items-center justify-center">
                    <Loader2 className="w-6 h-6 animate-spin text-[#5938F5]" />
                    <span className="text-xs text-slate-400 mt-2">Loading messages...</span>
                  </div>
                ) : messagesError && messages.length === 0 ? (
                  <div className="py-16 text-center space-y-3">
                    <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 mx-auto flex items-center justify-center text-rose-600 shadow-xs">
                      <AlertCircle className="w-6 h-6" />
                    </div>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Unable to Load Messages
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                      {messagesError}
                    </p>
                    {selectedId && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsLoadingMessages(true);
                          fetchMessages(selectedId, true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold shadow-xs cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Retry
                      </button>
                    )}
                  </div>
                ) : messages.length === 0 ? (
                  <div className="py-16 text-center text-slate-400 space-y-2">
                    <div className="w-12 h-12 rounded-2xl bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 mx-auto flex items-center justify-center text-slate-400 shadow-xs">
                      <MessageSquare className="w-6 h-6" />
                    </div>
                    <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                      No messages recorded yet
                    </p>
                    <p className="text-[11px] text-slate-400 max-w-xs mx-auto">
                      Send a message below to start chatting over WhatsApp Business.
                    </p>
                  </div>
                ) : (
                  <>
                    {messagesError && (
                      <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs flex items-center justify-between gap-2">
                        <span>{messagesError}</span>
                        {selectedId && (
                          <button
                            type="button"
                            onClick={() => fetchMessages(selectedId, false)}
                            className="font-semibold underline cursor-pointer shrink-0"
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    )}
                    {messages.map((m) => {
                    const isAgent = m.sender === "agent";
                    const isFailed = m.status === "failed";

                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isAgent ? "items-end" : "items-start"}`}
                      >
                        {/* Bubble Container */}
                        <div
                          className={`max-w-[85%] sm:max-w-[70%] p-3 rounded-2xl text-xs sm:text-sm leading-relaxed shadow-xs transition-all ${
                            isAgent
                              ? isFailed
                                ? "bg-white dark:bg-[#111827] border border-rose-300 dark:border-rose-900 text-slate-900 dark:text-white rounded-tr-xs"
                                : "bg-[#5938F5] text-white rounded-tr-xs"
                              : "bg-white dark:bg-[#182236] border border-slate-200/70 dark:border-slate-800 text-slate-900 dark:text-slate-100 rounded-tl-xs"
                          }`}
                        >
                          {/* Rich Media Rendering (Image / Audio / Video / Document) */}
                          {m.type === "image" && m.mediaPreviewUrl && (
                            <div className="mb-2 space-y-1.5">
                              <a
                                href={m.mediaPreviewUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="block overflow-hidden rounded-xl border border-black/10"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={m.mediaPreviewUrl}
                                  alt={m.mediaFileName || "WhatsApp image"}
                                  className="max-h-64 w-full object-cover bg-slate-100"
                                />
                              </a>
                              <div className="flex items-center justify-between gap-2 text-[10px]">
                                <span className="truncate opacity-75">
                                  {m.mediaFileName || "Image attachment"}
                                </span>
                                <a
                                  href={`${m.mediaPreviewUrl}${m.mediaPreviewUrl.includes("?") ? "&" : "?"}download=1`}
                                  className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 shrink-0 hover:opacity-90"
                                >
                                  <Download className="w-3 h-3" />
                                  Download
                                </a>
                              </div>
                            </div>
                          )}

                          {m.type === "audio" && m.mediaPreviewUrl && (
                            <div className="mb-2 space-y-1.5">
                              <audio
                                controls
                                preload="metadata"
                                src={m.mediaPreviewUrl}
                                className="w-full max-w-[260px] h-9"
                              />
                              <div className="flex items-center justify-between gap-2 text-[10px]">
                                <span className="truncate opacity-75">
                                  {m.mediaFileName || "Audio message"}
                                </span>
                                <a
                                  href={`${m.mediaPreviewUrl}${m.mediaPreviewUrl.includes("?") ? "&" : "?"}download=1`}
                                  className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 shrink-0 hover:opacity-90"
                                >
                                  <Download className="w-3 h-3" />
                                  Download
                                </a>
                              </div>
                            </div>
                          )}

                          {m.type === "video" && m.mediaPreviewUrl && (
                            <div className="mb-2 space-y-1.5">
                              <div className="overflow-hidden rounded-xl border border-black/10">
                                <video
                                  controls
                                  preload="metadata"
                                  src={m.mediaPreviewUrl}
                                  className="max-h-64 w-full bg-black"
                                />
                              </div>
                              <div className="flex items-center justify-between gap-2 text-[10px]">
                                <span className="truncate opacity-75">
                                  {m.mediaFileName || "Video attachment"}
                                </span>
                                <a
                                  href={`${m.mediaPreviewUrl}${m.mediaPreviewUrl.includes("?") ? "&" : "?"}download=1`}
                                  className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 shrink-0 hover:opacity-90"
                                >
                                  <Download className="w-3 h-3" />
                                  Download
                                </a>
                              </div>
                            </div>
                          )}

                          {m.type === "document" && m.mediaPreviewUrl && (
                            <a
                              href={`${m.mediaPreviewUrl}${m.mediaPreviewUrl.includes("?") ? "&" : "?"}download=1`}
                              className={`mb-2 flex items-center gap-2.5 p-2.5 rounded-xl border transition-colors ${
                                isAgent && !isFailed
                                  ? "bg-white/15 border-white/20 hover:bg-white/20 text-white"
                                  : "bg-slate-50 border-slate-200 hover:bg-slate-100 text-slate-800"
                              }`}
                            >
                              <FileText className="w-5 h-5 shrink-0" />
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold truncate">
                                  {m.mediaFileName || "Document attachment"}
                                </div>
                                <div className="text-[10px] opacity-75 truncate">
                                  {m.mediaMimeType || "Download file"}
                                </div>
                              </div>
                              <Download className="w-4 h-4 shrink-0" />
                            </a>
                          )}

                          {m.text && <p className="whitespace-pre-wrap break-words">{m.text}</p>}

                          {/* Bubble Footer: Timestamp & Delivery State Ticks */}
                          <div
                            className={`flex items-center justify-end gap-1 text-[10px] mt-1 ${
                              isAgent
                                ? isFailed
                                  ? "text-rose-600 dark:text-rose-400 font-semibold"
                                  : "text-white/80"
                                : "text-slate-400"
                            }`}
                          >
                            <span>{m.time}</span>

                            {isAgent && (
                              <span className="inline-flex items-center ml-0.5">
                                {isFailed ? (
                                  <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
                                ) : m.status === "read" ? (
                                  <CheckCheck className="w-3.5 h-3.5 text-sky-300" />
                                ) : m.status === "delivered" ? (
                                  <CheckCheck className="w-3.5 h-3.5 text-white/80" />
                                ) : (
                                  <Check className="w-3.5 h-3.5 text-white/80" />
                                )}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Subtle Failed Message State & Intelligent Action */}
                        {isFailed && (
                          <div className="flex items-center gap-2 mt-1 text-[11px] text-rose-600 dark:text-rose-400 font-medium flex-wrap">
                            <span className="flex items-center gap-1">
                              <AlertCircle className="w-3 h-3" />
                              Not delivered
                            </span>
                            {m.errorCode === 131047 || m.errorCode === 131030 || m.errorType === "window_closed" ? (
                              <button
                                type="button"
                                onClick={() => handleRetry(m.text, m.id, m.errorCode, m.errorType)}
                                className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 hover:bg-amber-100 text-amber-800 dark:text-amber-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                              >
                                <Send className="w-3 h-3" />
                                Send Template
                              </button>
                            ) : m.errorCode === 133010 || m.errorType === "phone_registration_required" || m.errorType === "registration" ? (
                              <Link
                                href="/settings?tab=production&action=register"
                                className="px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 hover:bg-rose-100 text-rose-800 dark:text-rose-300 text-[10px] font-semibold flex items-center gap-1 transition-colors"
                              >
                                <ShieldCheck className="w-3 h-3" />
                                Register PIN
                              </Link>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleRetry(m.text, m.id, m.errorCode, m.errorType, m.retryMedia)}
                                className="px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 hover:bg-rose-100 text-rose-700 dark:text-rose-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Retry
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setErrorModal({
                                  open: true,
                                  messageText: m.text,
                                  errorMessage: m.errorMessage || "WhatsApp could not deliver the outbound message.",
                                  errorCode: m.errorCode,
                                  errorType: m.errorType,
                                  phone: activeConv.phone,
                                })
                              }
                              className="text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 text-[10px] underline cursor-pointer"
                            >
                              View details
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  </>
                )}
              </div>

              {/* 3. FIXED MESSAGE COMPOSER */}
              <div className="p-2.5 sm:p-3.5 border-t border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#111827] shrink-0 sticky bottom-0 z-20 pb-safe">
                {/* 24-Hour Window Expired Notice with Template Quick Action */}
                {activeWindow && !activeWindow.isOpen && (
                  <div className="mb-2.5 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 flex items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200 max-w-4xl mx-auto flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span className="text-[11px] leading-relaxed">
                        <strong>24h Window Expired:</strong> Free-form text is temporarily paused. Send an approved template message to re-open the conversation.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSendTemplate("hello_world")}
                      disabled={isSending}
                      className="px-3 py-1.5 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white font-semibold text-xs shrink-0 shadow-xs cursor-pointer transition-colors"
                    >
                      {isSending ? "Sending..." : "Send 'hello_world' Template"}
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] px-1 pb-2 max-w-4xl mx-auto">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500 dark:text-slate-400 font-medium">Environment:</span>
                    {environment === "sandbox" ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-bold text-[10px] bg-amber-500 text-white tracking-wide uppercase shadow-xs">
                        <Beaker className="w-3 h-3" />
                        SANDBOX
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-bold text-[10px] bg-[#5938F5] text-white tracking-wide uppercase shadow-xs">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                        PRODUCTION
                      </span>
                    )}
                    <span className="text-slate-500 dark:text-slate-400 text-[11px] hidden sm:inline">
                      {environment === "sandbox"
                        ? "• Sending via Sandbox Test Number (Safe testing)"
                        : "• Sending via Verified Business Number (Live customer)"}
                    </span>
                  </div>
                  <Link
                    href="/settings"
                    className="text-[#5938F5] dark:text-violet-400 hover:underline text-[11px] font-medium shrink-0 ml-2"
                  >
                    Manage Connections
                  </Link>
                </div>
                {/* Hidden direct file input */}
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  accept="image/jpeg,image/png,image/webp,audio/mpeg,audio/aac,audio/mp4,audio/ogg,video/mp4,application/pdf,text/plain,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      setStagedAsset(null);
                      setStagedFile(file);
                    }
                    e.target.value = "";
                  }}
                />

                {/* Staged Attachment Preview Strip */}
                {(stagedFile || stagedAsset) && (
                  <div className="mb-2.5 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 max-w-4xl mx-auto flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-[#5938F5]/10 text-[#5938F5] flex items-center justify-center shrink-0">
                        {(stagedAsset?.mediaType === "image" || stagedFile?.type.startsWith("image/")) ? (
                          <ImageIcon className="w-4 h-4" />
                        ) : (stagedAsset?.mediaType === "audio" || stagedFile?.type.startsWith("audio/")) ? (
                          <FileAudio className="w-4 h-4" />
                        ) : (stagedAsset?.mediaType === "video" || stagedFile?.type.startsWith("video/")) ? (
                          <FileVideo className="w-4 h-4" />
                        ) : (
                          <FileText className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {stagedAsset?.fileName || stagedFile?.name}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {mediaUploadStatus ||
                            (stagedAsset
                              ? `From Media Library (${stagedAsset.mediaType})`
                              : `Ready to upload (${Math.max(1, Math.round((stagedFile?.size || 0) / 1024))} KB)`)}
                        </div>
                        {mediaUploadPercent !== null && (
                          <div className="mt-1.5 w-44 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-[#5938F5] transition-all duration-150"
                              style={{ width: `${mediaUploadPercent}%` }}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isSending}
                      onClick={() => {
                        setStagedFile(null);
                        setStagedAsset(null);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
                      aria-label="Remove attachment"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {voiceRecordingError && (
                  <div className="max-w-4xl mx-auto mb-2 px-3 py-2 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-xs flex items-center justify-between gap-2">
                    <span>{voiceRecordingError}</span>
                    <button
                      type="button"
                      onClick={() => setVoiceRecordingError(null)}
                      className="p-1 rounded hover:bg-amber-100 cursor-pointer"
                      aria-label="Dismiss voice recording notice"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {isRecordingVoice && (
                  <div className="max-w-4xl mx-auto mb-2 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 text-xs flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 font-medium">
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
                      Recording voice note ({String(Math.floor(voiceRecordingSeconds / 60)).padStart(2, "0")}:
                      {String(voiceRecordingSeconds % 60).padStart(2, "0")})
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => stopVoiceRecording(true)}
                        className="px-2.5 py-1 rounded-lg border border-rose-300 bg-white text-rose-700 font-semibold hover:bg-rose-100 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => stopVoiceRecording(false)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        Attach Voice Note
                      </button>
                    </div>
                  </div>
                )}

                {showAiAssist && selectedId && (
                  <div className="max-w-4xl mx-auto mb-2.5 p-3 rounded-2xl border border-violet-200 dark:border-violet-800/70 bg-violet-50/70 dark:bg-violet-950/30 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-violet-800 dark:text-violet-300">
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>AI Message Assistant</span>
                        <span className="text-[10px] font-medium text-violet-600/80 dark:text-violet-400">
                          (Review before sending — never auto-sends)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowAiAssist(false)}
                        className="p-1 rounded-lg text-violet-500 hover:bg-violet-100 dark:hover:bg-violet-900/40 cursor-pointer"
                        aria-label="Close AI assistant"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          ["generate_reply", "Generate Reply"],
                          ["suggest_next_response", "Suggest Next"],
                          ["summarize_conversation", "Summarize Chat"],
                          ["improve_writing", "Improve Writing"],
                          ["make_professional", "Professional"],
                          ["make_friendly", "Friendly"],
                          ["make_shorter", "Shorter"],
                          ["make_detailed", "Detailed"],
                          ["fix_grammar", "Fix Grammar"],
                        ] as const
                      ).map(([actId, label]) => (
                        <button
                          key={actId}
                          type="button"
                          disabled={aiAssistLoading}
                          onClick={() => runAiAssistant(actId)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                            aiAssistAction === actId && aiAssistLoading
                              ? "bg-violet-600 text-white border-violet-600"
                              : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-violet-200/80 dark:border-violet-800 hover:bg-violet-100 dark:hover:bg-violet-900/50"
                          }`}
                        >
                          {label}
                        </button>
                      ))}

                      <div className="inline-flex items-center gap-1 bg-white dark:bg-slate-900 border border-violet-200/80 dark:border-violet-800 rounded-lg px-1.5 py-0.5">
                        <select
                          value={aiTranslateLang}
                          onChange={(e) => setAiTranslateLang(e.target.value)}
                          className="text-[11px] bg-transparent text-slate-700 dark:text-slate-200 focus:outline-none"
                          aria-label="Translate target language"
                        >
                          <option value="English">English</option>
                          <option value="Hindi">Hindi</option>
                          <option value="Spanish">Spanish</option>
                          <option value="French">French</option>
                          <option value="Arabic">Arabic</option>
                          <option value="German">German</option>
                          <option value="Portuguese">Portuguese</option>
                        </select>
                        <button
                          type="button"
                          disabled={aiAssistLoading}
                          onClick={() => runAiAssistant("translate")}
                          className="px-2 py-0.5 rounded bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                        >
                          Translate
                        </button>
                      </div>
                    </div>

                    {aiAssistLoading && (
                      <div className="flex items-center gap-2 text-xs text-violet-700 dark:text-violet-300 py-1">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Generating with AI...</span>
                      </div>
                    )}

                    {aiAssistError && (
                      <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                        {aiAssistError}
                      </div>
                    )}

                    {aiAssistResult && (
                      <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-violet-200 dark:border-violet-800 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                            {aiAssistResult.isSummary ? "Conversation Summary" : "Suggested Draft"}
                          </span>
                        </div>
                        <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                          {aiAssistResult.suggestion}
                        </p>
                        <div className="flex items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setAiAssistResult(null)}
                            className="px-2.5 py-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            Dismiss
                          </button>
                          {!aiAssistResult.isSummary && (
                            <button
                              type="button"
                              onClick={() => {
                                setInputText(aiAssistResult.suggestion);
                                setAiAssistResult(null);
                                setShowAiAssist(false);
                                setTimeout(() => textareaRef.current?.focus(), 30);
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-[11px] font-semibold cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              Use in Composer
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <form
                  onSubmit={(e) => handleSendMessage(e)}
                  className="flex items-end gap-2 max-w-4xl mx-auto"
                >
                  <button
                    type="button"
                    disabled={isSending || isRecordingVoice}
                    onClick={() => setShowAiAssist((prev) => !prev)}
                    title="AI Message Assistant"
                    aria-label="Open AI Message Assistant"
                    className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer transition-colors disabled:opacity-40 ${
                      showAiAssist
                        ? "border-violet-400 bg-violet-600 text-white hover:bg-violet-700"
                        : "border-violet-200 dark:border-violet-800 bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 text-violet-700 dark:text-violet-300"
                    }`}
                  >
                    <Sparkles className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    disabled={isSending || isRecordingVoice || (activeWindow !== null && !activeWindow.isOpen)}
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach image, audio, video, or document"
                    aria-label="Attach file from computer"
                    className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-600 dark:text-slate-300 disabled:opacity-40 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    disabled={isSending || isRecordingVoice || (activeWindow !== null && !activeWindow.isOpen)}
                    onClick={() => {
                      setShowMediaPicker(true);
                      loadMediaLibrary();
                    }}
                    title="Choose from Media Library"
                    aria-label="Choose from Media Library"
                    className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-600 dark:text-slate-300 disabled:opacity-40 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                  >
                    <FolderOpen className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    disabled={isSending || (activeWindow !== null && !activeWindow.isOpen)}
                    onClick={() => (isRecordingVoice ? stopVoiceRecording(false) : startVoiceRecording())}
                    title={isRecordingVoice ? "Stop and attach voice note" : "Record voice message"}
                    aria-label={isRecordingVoice ? "Stop and attach voice note" : "Record voice message"}
                    className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer transition-colors disabled:opacity-40 ${
                      isRecordingVoice
                        ? "border-rose-300 bg-rose-600 text-white hover:bg-rose-700"
                        : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-600 dark:text-slate-300"
                    }`}
                  >
                    {isRecordingVoice ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-4 h-4" />}
                  </button>

                  <button
                    type="button"
                    disabled={isSending}
                    onClick={() => openCrmDrawer("schedule")}
                    title="Schedule WhatsApp Follow-up or Reminder"
                    aria-label="Schedule WhatsApp Follow-up or Reminder"
                    className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-600 dark:text-slate-300 disabled:opacity-40 hidden sm:flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                  >
                    <CalendarClock className="w-4 h-4" />
                  </button>

                  <div className="flex-1 min-h-[44px] rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2 flex items-center focus-within:ring-2 focus-within:ring-[#5938F5]/20 focus-within:border-[#5938F5] transition-all">
                    <textarea
                      ref={textareaRef}
                      rows={1}
                      value={inputText}
                      onChange={handleTextareaChange}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSendMessage();
                        }
                      }}
                      placeholder={
                        activeWindow && !activeWindow.isOpen
                          ? "Customer window expired. Use 'Send Template' button above to re-open..."
                          : stagedFile || stagedAsset
                          ? "Add an optional caption (optional for images/videos/documents)..."
                          : "Type a message..."
                      }
                      disabled={isSending || (activeWindow !== null && !activeWindow.isOpen)}
                      className="w-full text-xs sm:text-sm bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none resize-none leading-relaxed disabled:opacity-50"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={
                      (!inputText.trim() && !stagedFile && !stagedAsset) ||
                      isSending ||
                      (activeWindow !== null && !activeWindow.isOpen)
                    }
                    aria-label="Send WhatsApp message"
                    className="w-11 h-11 rounded-full bg-[#5938F5] hover:bg-[#4d2ee0] disabled:opacity-40 text-white font-semibold shadow-sm transition-all flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    {isSending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4 ml-0.5" />
                    )}
                  </button>
                </form>
              </div>
            </>
          ) : (
            /* No conversation selected placeholder (Desktop) */
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-400 space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 flex items-center justify-center text-slate-400 shadow-xs">
                <MessageSquare className="w-7 h-7 text-[#5938F5]" />
              </div>
              <h3 className="text-base font-bold text-slate-800 dark:text-slate-200">
                Select a WhatsApp Chat
              </h3>
              <p className="text-xs text-slate-400 max-w-sm leading-relaxed">
                Choose a customer from the left list to review their live WhatsApp thread, or initiate a new business template.
              </p>
              <button
                onClick={() => setShowNewChat(true)}
                className="mt-2 px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold shadow-xs transition-all cursor-pointer"
              >
                Start New Chat
              </button>
            </div>
          )}
        </div>

        {/* ===================== DESKTOP CONTACT INFO SIDEBAR ===================== */}
        {activeConv && showContactInfo && (
          <div className="hidden xl:flex w-72 lg:w-80 border-l border-slate-200/80 dark:border-slate-800/80 flex-col h-full bg-slate-50/50 dark:bg-[#0e1424] p-5 overflow-y-auto space-y-5 shrink-0">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200/80 dark:border-slate-800/80">
              <span className="font-bold text-xs uppercase tracking-wider text-slate-700 dark:text-slate-300">
                Contact Details
              </span>
              <button
                type="button"
                onClick={() => setShowContactInfo(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                title="Hide Panel"
              >
                ✕
              </button>
            </div>

            {/* Profile Avatar & Details */}
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="w-16 h-16 rounded-full bg-gradient-to-tr from-slate-900 via-slate-800 to-[#5938F5] text-white font-extrabold text-xl flex items-center justify-center shadow-xs">
                {activeConv.name ? activeConv.name[0]?.toUpperCase() : "W"}
              </div>
              <div>
                <h4 className="font-extrabold text-sm text-slate-900 dark:text-white">
                  {activeConv.name}
                </h4>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                  {activeConv.phone}
                </p>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="grid grid-cols-2 gap-2 py-1">
              <button
                type="button"
                onClick={() => openCrmDrawer("overview")}
                className="px-3 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold cursor-pointer col-span-2"
              >
                Open Full CRM Profile
              </button>
              <button
                type="button"
                onClick={() => openCrmDrawer("reminders")}
                className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Add Reminder
              </button>
              <button
                type="button"
                onClick={() => openCrmDrawer("schedule")}
                className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Schedule WA
              </button>
              <a
                href={`tel:${activeConv.rawPhone}`}
                className="col-span-2 px-4 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 text-xs font-semibold shadow-xs hover:bg-slate-50 transition-colors"
              >
                <Phone className="w-3.5 h-3.5 text-[#5938F5]" />
                <span>Call Phone</span>
              </a>
            </div>

            {/* Tags */}
            <div className="space-y-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Tags & Segments
              </span>
              <div className="flex flex-wrap gap-1.5">
                <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                  Active WhatsApp
                </span>
                <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border border-indigo-500/20">
                  WhatsApp Business
                </span>
              </div>
            </div>

            {/* Notes Section */}
            <div className="space-y-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Workspace Notes
              </span>
              <textarea
                value={contactNotes}
                onChange={(e) => setContactNotes(e.target.value)}
                rows={3}
                className="w-full p-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-1 focus:ring-[#5938F5] resize-none"
              />
            </div>

            {/* Assigned Agent (Real Workspace Team Routing) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Assigned Agent
                </span>
                {assignmentNotice && (
                  <span className="text-[10px] font-semibold text-emerald-600">
                    {assignmentNotice}
                  </span>
                )}
              </div>
              <select
                value={activeConv.assignedUserId || ""}
                disabled={isAssigningAgent}
                onChange={(e) => handleAssignAgent(e.target.value)}
                className="w-full px-3 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-[#5938F5] disabled:opacity-50"
              >
                <option value="">Unassigned</option>
                {teamMembers.map((tm) => (
                  <option key={tm.id} value={tm.id}>
                    {tm.name || tm.email} ({tm.workspaceRole})
                  </option>
                ))}
              </select>
              <Link
                href="/team"
                className="inline-block text-[11px] text-[#5938F5] hover:underline font-medium"
              >
                Manage workspace team →
              </Link>
            </div>
          </div>
        )}
      </div>

      {/* ===================== MOBILE CONTACT INFO MODAL ===================== */}
      {mobileInfoOpen && activeConv && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-150">
          <div className="w-full sm:max-w-md bg-white dark:bg-[#111827] rounded-t-3xl sm:rounded-2xl p-5 border border-slate-200 dark:border-slate-800 shadow-xl space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Contact Info</h3>
              <button
                type="button"
                onClick={() => setMobileInfoOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-col items-center text-center space-y-2 pt-2">
              <div className="w-16 h-16 rounded-full bg-gradient-to-tr from-slate-900 via-slate-800 to-[#5938F5] text-white font-extrabold text-xl flex items-center justify-center shadow-xs">
                {activeConv.name ? activeConv.name[0]?.toUpperCase() : "W"}
              </div>
              <div>
                <h4 className="font-extrabold text-base text-slate-900 dark:text-white">
                  {activeConv.name}
                </h4>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {activeConv.phone}
                </p>
              </div>
            </div>

            <div className="pt-2 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setMobileInfoOpen(false);
                  openCrmDrawer("overview");
                }}
                className="w-full py-2.5 rounded-xl bg-[#5938F5] text-white text-xs font-semibold cursor-pointer"
              >
                Open Full CRM Profile &amp; Reminders
              </button>
              <a
                href={`tel:${activeConv.rawPhone}`}
                className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 hover:bg-slate-200"
              >
                <Phone className="w-4 h-4 text-[#5938F5]" />
                <span>Call {activeConv.phone}</span>
              </a>
            </div>

            <div className="space-y-1.5 pt-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                WhatsApp Channel
              </span>
              <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200/60 dark:border-slate-700/60">
                WhatsApp Connected. Supports text messages, templates, and real-time delivery status updates.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ===================== ADMINISTRATOR ERROR DETAILS MODAL ===================== */}
      {errorModal.open && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="w-full max-w-md bg-white dark:bg-[#111827] rounded-2xl p-5 border border-slate-200 dark:border-slate-800 shadow-xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Message Delivery Diagnostics
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setErrorModal({ open: false, messageText: "", errorMessage: "" })}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-700/60 space-y-1 font-mono">
                <div className="text-slate-400 text-[10px] uppercase font-bold">Message Content</div>
                <div className="text-slate-800 dark:text-slate-200 text-xs italic">
                  &quot;{errorModal.messageText}&quot;
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-900 dark:text-rose-200 space-y-1.5">
                <div className="font-semibold text-xs flex items-center gap-1.5">
                  <span>Delivery Details:</span>
                </div>
                <p className="leading-relaxed text-[11px] font-sans">
                  {errorModal.errorMessage}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-700/60 space-y-1">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">
                  Recommended Action
                </span>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  {errorModal.errorCode === 133010 || errorModal.errorType === "phone_registration_required" || errorModal.errorType === "registration"
                    ? "This phone number is not registered yet. Complete the 6-digit two-step verification PIN registration in Settings to enable messaging."
                    : errorModal.errorCode === 131047 || errorModal.errorCode === 131030 || errorModal.errorType === "window_closed"
                    ? "Customer 24h service window has expired. Outside this window, WhatsApp requires sending an approved Template message (e.g. 'hello_world') to re-engage with the customer."
                    : errorModal.errorCode === 190
                    ? "Your WhatsApp connection has expired. Reconnect WhatsApp in Settings to restore messaging."
                    : "Check your WhatsApp Business Account connection in Settings and verify your phone number status."}
                </p>
              </div>
            </div>

            <div className="pt-2 flex items-center justify-between">
              <Link
                href="/settings"
                className="px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold shadow-xs flex items-center gap-1.5"
              >
                <span>Check WhatsApp Connection</span>
                <ExternalLink className="w-3 h-3" />
              </Link>
              <button
                type="button"
                onClick={() => setErrorModal({ open: false, messageText: "", errorMessage: "" })}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================== NEW CHAT MODAL ===================== */}
      {showNewChat && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-md w-full shadow-xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Start WhatsApp Conversation
              </h3>
              <button
                type="button"
                onClick={() => setShowNewChat(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              To start a conversation outside an active 24h customer window, WhatsApp requires sending an approved template message.
            </p>

            {newChatError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{newChatError}</span>
              </div>
            )}

            <form onSubmit={handleStartNewChat} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Recipient Phone Number (with Country Code)
                </label>
                <input
                  type="text"
                  value={newChatNumber}
                  onChange={(e) => setNewChatNumber(e.target.value)}
                  placeholder="e.g. +14155550192 or +919876543210"
                  required
                  className="w-full px-3.5 py-2.5 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#5938F5]/20 focus:border-[#5938F5] font-mono"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewChat(false)}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isStartingChat || !newChatNumber.trim()}
                  className="px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] disabled:opacity-50 text-white font-semibold text-xs shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  {isStartingChat ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Sending HSM Ping...
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      Initiate Chat
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* ===================== MEDIA LIBRARY PICKER MODAL ===================== */}
      {showMediaPicker && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 max-w-2xl w-full shadow-xl space-y-4 max-h-[82vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Choose from Media Library
                </h3>
                <p className="text-[11px] text-slate-500">
                  Select an image, audio clip, video, or document to send in this WhatsApp chat
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMediaPicker(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="text"
                value={mediaSearch}
                onChange={(e) => setMediaSearch(e.target.value)}
                placeholder="Search media files..."
                className="flex-1 min-w-[180px] px-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
              />
              {(["all", "image", "audio", "video", "document"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setMediaTypeFilter(t)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold capitalize cursor-pointer ${
                    mediaTypeFilter === t
                      ? "bg-[#5938F5] text-white"
                      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto">
              {loadingMediaAssets ? (
                <div className="py-12 flex flex-col items-center justify-center text-slate-400 gap-2">
                  <Loader2 className="w-5 h-5 animate-spin text-[#5938F5]" />
                  <span className="text-xs">Loading Media Library...</span>
                </div>
              ) : mediaAssets.filter((a) => {
                  const matchesType = mediaTypeFilter === "all" || a.mediaType === mediaTypeFilter;
                  const matchesQ =
                    !mediaSearch.trim() ||
                    a.fileName.toLowerCase().includes(mediaSearch.toLowerCase()) ||
                    (a.folder || "").toLowerCase().includes(mediaSearch.toLowerCase());
                  return matchesType && matchesQ;
                }).length === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <p className="text-xs text-slate-500">
                    No matching files in your Media Library yet.
                  </p>
                  <Link
                    href="/media"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#5938F5] text-white text-xs font-semibold"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Open Media Library</span>
                  </Link>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {mediaAssets
                    .filter((a) => {
                      const matchesType = mediaTypeFilter === "all" || a.mediaType === mediaTypeFilter;
                      const matchesQ =
                        !mediaSearch.trim() ||
                        a.fileName.toLowerCase().includes(mediaSearch.toLowerCase()) ||
                        (a.folder || "").toLowerCase().includes(mediaSearch.toLowerCase());
                      return matchesType && matchesQ;
                    })
                    .map((asset) => (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => {
                          setStagedFile(null);
                          setStagedAsset(asset);
                          setShowMediaPicker(false);
                        }}
                        className="text-left p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-[#5938F5] hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-all cursor-pointer space-y-2"
                      >
                        <div className="h-24 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center overflow-hidden">
                          {asset.mediaType === "image" ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={asset.contentUrl}
                              alt={asset.fileName}
                              className="w-full h-full object-cover"
                            />
                          ) : asset.mediaType === "audio" ? (
                            <FileAudio className="w-7 h-7 text-[#5938F5]" />
                          ) : asset.mediaType === "video" ? (
                            <FileVideo className="w-7 h-7 text-[#5938F5]" />
                          ) : (
                            <FileText className="w-7 h-7 text-[#5938F5]" />
                          )}
                        </div>
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {asset.fileName}
                        </div>
                        <div className="text-[10px] text-slate-400 uppercase flex items-center justify-between">
                          <span>{asset.mediaType}</span>
                          <span>{Math.max(1, Math.round(asset.fileSize / 1024))} KB</span>
                        </div>
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* ===================== CRM CONTACT PROFILE DRAWER ===================== */}
      <ContactCrmPanel
        contactId={selectedId}
        environment={environment}
        isOpen={crmDrawerOpen && Boolean(selectedId)}
        onClose={() => setCrmDrawerOpen(false)}
        initialTab={crmDrawerTab}
        onContactUpdated={() => void fetchConversations(false)}
        onQuickSendWhatsApp={() => {
          setTimeout(() => textareaRef.current?.focus(), 40);
        }}
      />
    </AppLayout>
  );
}

export default function InboxPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-slate-500">
          <div className="flex items-center gap-2">
            <Loader2 className="w-5 h-5 animate-spin text-[#5938F5]" />
            <span className="text-sm font-medium">Loading Live Inbox...</span>
          </div>
        </div>
      }
    >
      <InboxContent />
    </Suspense>
  );
}
