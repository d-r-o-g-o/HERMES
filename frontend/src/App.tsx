import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  HardDrive,
  Folder,
  FileText,
  Upload,
  FolderUp,
  FolderPlus,
  Users,
  Star,
  Link2,
  Trash2,
  Shield,
  KeyRound,
  LogOut,
  Search,
  LayoutGrid,
  List,
  Download,
  Share2,
  Info,
  Edit3,
  Copy,
  Check,
  RotateCcw,
  ChevronRight,
  FolderKanban,
  UploadCloud,
  RefreshCw,
  Camera,
  UserRound,
  Pencil,
} from 'lucide-react';
import {
  apiFetch,
  ApiError,
  queryServerUploadOffset,
  setCsrfToken,
  uploadChunkWithProgress,
} from './api/client';
import type {
  AccessLevel,
  Breadcrumb,
  MeResponse,
  NodeItem,
  ServerCapabilities,
  ShareLinkEntry,
  TeamDrive,
  UploadJob,
  User,
} from './types';
import {
  copyToClipboard,
  extractDroppedItems,
  formatBytes,
  formatDateTime,
  permissionRank,
} from './utils/format';
import { AuthScreen } from './components/AuthScreen';
import { PublicLinkPage } from './components/PublicLinkPage';
import { TransferDrawer } from './components/TransferDrawer';
import { InspectorDrawer } from './components/InspectorDrawer';
import { ShareModal } from './components/ShareModal';
import { TokensView } from './components/TokensView';
import { AdminConsole } from './components/AdminConsole';
import { PasswordInput } from './components/PasswordInput';
import { CustomSelect, type SelectOption } from './components/CustomSelect';
import { BrandMark, FileTile } from './components/ui';

type NavSection =
  | 'my_files'
  | 'team_drive'
  | 'shared_with_me'
  | 'starred'
  | 'links'
  | 'tokens'
  | 'trash'
  | 'admin'
  | 'search';

export const App: React.FC = () => {
  // Check if visiting an internal shareable link (/s/<token>)
  const path = window.location.pathname;
  if (path.startsWith('/s/')) {
    const token = path.slice(3).split('/')[0];
    if (token) {
      return <PublicLinkPage token={token} />;
    }
  }

  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [clientIp, setClientIp] = useState('');
  const [capabilities, setCapabilities] = useState<ServerCapabilities>({
    chunk_size_bytes: 16 * 1024 * 1024,
    max_upload_size_bytes: 50 * 1024 * 1024 * 1024,
    default_conflict_policy: 'auto_rename',
    trash_retention_days: 30,
  });

  // Navigation & Explorer State
  const [section, setSection] = useState<NavSection>('my_files');
  const [activeTeamDrive, setActiveTeamDrive] = useState<TeamDrive | null>(null);
  const [teamDrives, setTeamDrives] = useState<TeamDrive[]>([]);
  const [currentParentId, setCurrentParentId] = useState<string | null>(null);
  const [folderPermission, setFolderPermission] = useState<AccessLevel>('owner');
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>([]);
  const [items, setItems] = useState<NodeItem[]>([]);
  const [myLinks, setMyLinks] = useState<ShareLinkEntry[]>([]);
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [loadingItems, setLoadingItems] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [conflictPolicy, setConflictPolicy] = useState<'auto_rename' | 'overwrite'>('auto_rename');
  const [draggingOver, setDraggingOver] = useState(false);
  const [copiedHashId, setCopiedHashId] = useState('');
  const [copiedLinkToken, setCopiedLinkToken] = useState('');
  const [toast, setToast] = useState('');

  // Drawers & Modals
  const [inspectNodeId, setInspectNodeId] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<{
    id: string;
    name: string;
    nodeType: 'folder' | 'file';
  } | null>(null);
  const [tdMembersModal, setTdMembersModal] = useState<TeamDrive | null>(null);
  const [tdMembers, setTdMembers] = useState<any[]>([]);
  const [dirTargets, setDirTargets] = useState<{ users: any[]; groups: any[] }>({
    users: [],
    groups: [],
  });
  const [tdTargetChoice, setTdTargetChoice] = useState('');
  const [tdTargetPerm, setTdTargetPerm] = useState<'viewer' | 'uploader' | 'editor' | 'manager'>(
    'editor'
  );
  const [changePwOpen, setChangePwOpen] = useState(false);
  const [cpCurrent, setCpCurrent] = useState('');
  const [cpNew, setCpNew] = useState('');
  const [cpConfirm, setCpConfirm] = useState('');

  // Profile edit modal
  const [profileOpen, setProfileOpen] = useState(false);
  const [pfName, setPfName] = useState('');
  const [pfBio, setPfBio] = useState('');
  const [pfSaving, setPfSaving] = useState(false);
  const [avatarVersion, setAvatarVersion] = useState(0);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Resumable Upload Queue
  const [uploadJobs, setUploadJobs] = useState<UploadJob[]>([]);
  const jobsRef = useRef<UploadJob[]>([]);
  jobsRef.current = uploadJobs;
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const activeRunnersRef = useRef<Set<string>>(new Set());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3200);
  };

  const avatarUrl = (u: User | null): string | null => {
    if (!u || !u.has_avatar) return null;
    return `/api/v1/users/${u.id}/avatar?v=${u.avatar_updated_at || ''}:${avatarVersion}`;
  };

  const openProfile = () => {
    if (!user) return;
    setPfName(user.display_name);
    setPfBio(user.bio || '');
    setProfileOpen(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pfName.trim()) {
      showToast('Display name cannot be empty');
      return;
    }
    setPfSaving(true);
    try {
      await apiFetch('/api/v1/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ display_name: pfName.trim(), bio: pfBio }),
      });
      await refreshSession();
      setProfileOpen(false);
      showToast('Profile updated');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to update profile');
    } finally {
      setPfSaving(false);
    }
  };

  const handleAvatarFile = async (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      showToast('Avatar must be PNG, JPEG, WEBP or GIF');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      showToast('Avatar must be under 2 MB');
      return;
    }
    try {
      await apiFetch('/api/v1/auth/avatar', {
        method: 'POST',
        headers: { 'Content-Type': file.type },
        body: file,
      });
      await refreshSession();
      setAvatarVersion((v) => v + 1);
      showToast('Profile picture updated');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to upload picture');
    }
  };

  const handleRemoveAvatar = async () => {
    try {
      await apiFetch('/api/v1/auth/avatar', { method: 'DELETE' });
      await refreshSession();
      setAvatarVersion((v) => v + 1);
      showToast('Profile picture removed');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to remove picture');
    }
  };

  const refreshSession = useCallback(async () => {
    try {
      const me = await apiFetch<MeResponse>('/api/v1/auth/me');
      setUser(me.user);
      setCsrfToken(me.csrf_token || '');
      setClientIp(me.client_ip || '');
      if (me.capabilities) {
        setCapabilities(me.capabilities);
        if (me.capabilities.default_conflict_policy === 'overwrite') {
          setConflictPolicy('overwrite');
        }
      }
      if (!me.user.must_change_password) {
        const tdRes = await apiFetch<{ team_drives: TeamDrive[] }>('/api/v1/team-drives');
        setTeamDrives(tdRes.team_drives || []);
      }
    } catch {
      setUser(null);
      setCsrfToken('');
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const loadExplorerContent = useCallback(async () => {
    if (!user || user.must_change_password) return;
    if (section === 'tokens' || section === 'admin') return;

    setLoadingItems(true);
    try {
      if (section === 'my_files') {
        const qs = currentParentId ? `?parent_id=${encodeURIComponent(currentParentId)}` : '';
        const res = await apiFetch<{
          effective_permission: AccessLevel;
          breadcrumbs: Breadcrumb[];
          items: NodeItem[];
        }>(`/api/v1/vfs/list${qs}`);
        setItems(res.items || []);
        setBreadcrumbs(res.breadcrumbs || []);
        setFolderPermission(res.effective_permission || 'owner');
      } else if (section === 'team_drive' && activeTeamDrive) {
        const qs = currentParentId
          ? `?parent_id=${encodeURIComponent(currentParentId)}`
          : `?team_drive_id=${encodeURIComponent(activeTeamDrive.id)}`;
        const res = await apiFetch<{
          effective_permission: AccessLevel;
          breadcrumbs: Breadcrumb[];
          items: NodeItem[];
        }>(`/api/v1/vfs/list${qs}`);
        setItems(res.items || []);
        setBreadcrumbs(res.breadcrumbs || []);
        setFolderPermission(res.effective_permission || activeTeamDrive.effective_permission);
      } else if (section === 'shared_with_me') {
        if (currentParentId) {
          const res = await apiFetch<{
            effective_permission: AccessLevel;
            breadcrumbs: Breadcrumb[];
            items: NodeItem[];
          }>(`/api/v1/vfs/list?parent_id=${encodeURIComponent(currentParentId)}`);
          setItems(res.items || []);
          setBreadcrumbs(res.breadcrumbs || []);
          setFolderPermission(res.effective_permission || 'viewer');
        } else {
          const res = await apiFetch<{ items: NodeItem[] }>('/api/v1/shares/shared-with-me');
          setItems(res.items || []);
          setBreadcrumbs([]);
          setFolderPermission('none');
        }
      } else if (section === 'starred') {
        const res = await apiFetch<{ items: NodeItem[] }>('/api/v1/vfs/starred');
        setItems(res.items || []);
        setBreadcrumbs([]);
      } else if (section === 'trash') {
        const res = await apiFetch<{ items: NodeItem[] }>('/api/v1/vfs/trash');
        setItems(res.items || []);
        setBreadcrumbs([]);
      } else if (section === 'links') {
        const res = await apiFetch<{ links: ShareLinkEntry[] }>('/api/v1/share-links');
        setMyLinks(res.links || []);
      } else if (section === 'search') {
        const res = await apiFetch<{ items: NodeItem[] }>(
          `/api/v1/vfs/search?q=${encodeURIComponent(searchInput.trim())}`
        );
        setItems(res.items || []);
        setBreadcrumbs([]);
      }
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to load items');
    } finally {
      setLoadingItems(false);
    }
  }, [user, section, activeTeamDrive, currentParentId, searchInput]);

  useEffect(() => {
    void loadExplorerContent();
  }, [loadExplorerContent]);

  // --- Resumable Chunked Upload Pump -----------------------------------------

  const updateJob = useCallback((localId: string, patch: Partial<UploadJob>) => {
    setUploadJobs((prev) => prev.map((j) => (j.localId === localId ? { ...j, ...patch } : j)));
  }, []);

  const runSingleUploadJob = useCallback(
    async (job: UploadJob) => {
      if (activeRunnersRef.current.has(job.localId)) return;
      activeRunnersRef.current.add(job.localId);

      const controller = new AbortController();
      abortControllersRef.current.set(job.localId, controller);
      updateJob(job.localId, { status: 'uploading', errorMessage: undefined });

      try {
        let uploadId = job.uploadId;
        let chunkSize = capabilities.chunk_size_bytes || 16 * 1024 * 1024;
        let offset = 0;

        if (!uploadId) {
          const initRes = await apiFetch<{
            upload_id: string;
            chunk_size_bytes: number;
            received_bytes: number;
          }>('/api/v1/uploads/init', {
            method: 'POST',
            body: JSON.stringify({
              filename: job.file.name,
              size_bytes: job.totalBytes,
              parent_id: job.parentId,
              team_drive_id: job.parentId ? null : job.teamDriveId,
              relative_path: job.relativePath,
              conflict_policy: job.conflictPolicy,
            }),
          });
          uploadId = initRes.upload_id;
          chunkSize = initRes.chunk_size_bytes || chunkSize;
          offset = initRes.received_bytes || 0;
          updateJob(job.localId, { uploadId, uploadedBytes: offset });
        } else {
          // Resuming after Pause or network drop: query exact staged server offset!
          offset = await queryServerUploadOffset(uploadId);
          updateJob(job.localId, { uploadedBytes: offset });
        }

        while (offset < job.totalBytes) {
          if (controller.signal.aborted) {
            throw new DOMException('Paused', 'AbortError');
          }
          const end = Math.min(offset + chunkSize, job.totalBytes);
          const slice = job.file.slice(offset, end);
          const startedAt = performance.now();
          const baseOffset = offset;

          const nextOffset = await uploadChunkWithProgress(
            uploadId,
            offset,
            slice,
            (loadedInChunk) => {
              const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
              const speed = loadedInChunk / elapsedSec;
              updateJob(job.localId, {
                uploadedBytes: Math.min(job.totalBytes, baseOffset + loadedInChunk),
                speedBps: speed,
              });
            },
            controller.signal
          );

          offset = nextOffset;
          updateJob(job.localId, { uploadedBytes: offset });
        }

        const doneRes = await apiFetch<{ file: NodeItem }>(`/api/v1/uploads/${uploadId}/complete`, {
          method: 'POST',
        });

        updateJob(job.localId, {
          status: 'completed',
          uploadedBytes: job.totalBytes,
          speedBps: 0,
          sha256Hex: doneRes.file?.sha256_hex,
        });

        await Promise.all([loadExplorerContent(), refreshSession()]);
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          // Status already updated by pause or cancel handler
        } else {
          updateJob(job.localId, {
            status: 'error',
            speedBps: 0,
            errorMessage: err instanceof ApiError ? err.message : 'Transfer interrupted',
          });
        }
      } finally {
        abortControllersRef.current.delete(job.localId);
        activeRunnersRef.current.delete(job.localId);
      }
    },
    [capabilities.chunk_size_bytes, loadExplorerContent, refreshSession, updateJob]
  );

  useEffect(() => {
    const MAX_CONCURRENT = 2;
    const runningCount = uploadJobs.filter((j) => j.status === 'uploading').length;
    if (runningCount >= MAX_CONCURRENT) return;

    const queued = uploadJobs.filter(
      (j) => j.status === 'queued' && !activeRunnersRef.current.has(j.localId)
    );
    for (const nextJob of queued.slice(0, MAX_CONCURRENT - runningCount)) {
      void runSingleUploadJob(nextJob);
    }
  }, [uploadJobs, runSingleUploadJob]);

  const canUploadInCurrentView =
    (section === 'my_files' ||
      section === 'team_drive' ||
      (section === 'shared_with_me' && currentParentId !== null)) &&
    permissionRank(folderPermission) >= 2;

  const enqueueUploads = (entries: Array<{ file: File; relativeDir: string }>) => {
    if (!canUploadInCurrentView || entries.length === 0) return;

    const targetTeamDriveId =
      section === 'team_drive' && activeTeamDrive ? activeTeamDrive.id : null;

    const newJobs: UploadJob[] = entries.map((e) => ({
      localId: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      file: e.file,
      relativePath: e.relativeDir,
      parentId: currentParentId,
      teamDriveId: targetTeamDriveId,
      conflictPolicy,
      totalBytes: e.file.size,
      uploadedBytes: 0,
      speedBps: 0,
      status: 'queued',
    }));

    setUploadJobs((prev) => [...newJobs, ...prev]);
  };

  const handlePauseUpload = (localId: string) => {
    updateJob(localId, { status: 'paused', speedBps: 0 });
    abortControllersRef.current.get(localId)?.abort();
  };

  const handleResumeUpload = (localId: string) => {
    updateJob(localId, { status: 'queued', errorMessage: undefined });
  };

  const handleCancelUpload = async (localId: string) => {
    const job = jobsRef.current.find((j) => j.localId === localId);
    updateJob(localId, { status: 'cancelled', speedBps: 0 });
    abortControllersRef.current.get(localId)?.abort();
    if (job?.uploadId) {
      try {
        await apiFetch(`/api/v1/uploads/${job.uploadId}`, { method: 'DELETE' });
      } catch {
        // ignore
      }
    }
    setUploadJobs((prev) => prev.filter((j) => j.localId !== localId));
  };

  // --- File & Folder Actions -------------------------------------------------

  const handleCreateFolder = async () => {
    const name = window.prompt('New folder name:');
    if (!name || !name.trim()) return;
    try {
      await apiFetch('/api/v1/vfs/folders', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          parent_id: currentParentId,
          team_drive_id:
            !currentParentId && section === 'team_drive' && activeTeamDrive
              ? activeTeamDrive.id
              : null,
        }),
      });
      await loadExplorerContent();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to create folder');
    }
  };

  const handleRenameNode = async (item: NodeItem) => {
    const next = window.prompt(`Rename "${item.name}" to:`, item.name);
    if (!next || next.trim() === '' || next.trim() === item.name) return;
    try {
      await apiFetch(`/api/v1/vfs/nodes/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: next.trim() }),
      });
      await loadExplorerContent();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to rename item');
    }
  };

  const handleToggleStar = async (item: NodeItem) => {
    try {
      await apiFetch(`/api/v1/vfs/nodes/${item.id}/star`, {
        method: item.is_starred ? 'DELETE' : 'POST',
      });
      await loadExplorerContent();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to update star');
    }
  };

  const handleDuplicateFile = async (item: NodeItem) => {
    try {
      await apiFetch(`/api/v1/vfs/nodes/${item.id}/copy`, {
        method: 'POST',
        body: JSON.stringify({
          parent_id: item.parent_id,
          team_drive_id: item.team_drive_id,
        }),
      });
      showToast(`Created copy of "${item.name}"`);
      await Promise.all([loadExplorerContent(), refreshSession()]);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to copy file');
    }
  };

  const handleTrashNode = async (item: NodeItem) => {
    try {
      await apiFetch(`/api/v1/vfs/nodes/${item.id}/trash`, { method: 'POST' });
      showToast(`Moved "${item.name}" to Trash`);
      if (inspectNodeId === item.id) setInspectNodeId(null);
      await loadExplorerContent();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to trash item');
    }
  };

  const handleRestoreNode = async (item: NodeItem) => {
    try {
      await apiFetch(`/api/v1/vfs/nodes/${item.id}/restore`, { method: 'POST' });
      showToast(`Restored "${item.name}"`);
      await loadExplorerContent();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to restore item');
    }
  };

  const handlePurgeNode = async (item: NodeItem) => {
    if (!window.confirm(`Permanently delete "${item.name}"? This cannot be undone.`)) return;
    try {
      await apiFetch(`/api/v1/vfs/nodes/${item.id}`, { method: 'DELETE' });
      showToast(`Permanently deleted "${item.name}"`);
      await Promise.all([loadExplorerContent(), refreshSession()]);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to delete item');
    }
  };

  const handleEmptyTrash = async () => {
    if (!window.confirm('Permanently delete all items in your personal Trash?')) return;
    try {
      await apiFetch('/api/v1/vfs/trash', { method: 'DELETE' });
      showToast('Trash emptied');
      await Promise.all([loadExplorerContent(), refreshSession()]);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to empty Trash');
    }
  };

  const openTeamDriveMembers = async (td: TeamDrive) => {
    setTdMembersModal(td);
    const [mRes, dRes] = await Promise.all([
      apiFetch<{ members: any[] }>(`/api/v1/team-drives/${td.id}/members`),
      apiFetch<{ users: any[]; groups: any[] }>('/api/v1/directory/targets'),
    ]);
    setTdMembers(mRes.members || []);
    setDirTargets({ users: dRes.users || [], groups: dRes.groups || [] });
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setUser(null);
    setCsrfToken('');
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-400 text-sm">
        Connecting to HERMES...
      </div>
    );
  }

  if (!user) {
    return <AuthScreen mode="login" onAuthenticated={refreshSession} />;
  }

  if (user.must_change_password) {
    return (
      <AuthScreen
        mode="force_change_password"
        currentUser={user}
        onAuthenticated={refreshSession}
        onLogout={handleLogout}
      />
    );
  }

  const quotaPct =
    user.quota_bytes > 0 ? Math.min(100, Math.round((user.used_bytes / user.quota_bytes) * 100)) : 0;

  return (
    <div
      className="h-screen bg-slate-950 text-slate-100 flex overflow-hidden"
      onDragOver={(e) => {
        if (canUploadInCurrentView) {
          e.preventDefault();
          setDraggingOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDraggingOver(false);
      }}
      onDrop={async (e) => {
        if (!canUploadInCurrentView) return;
        e.preventDefault();
        setDraggingOver(false);
        const extracted = await extractDroppedItems(e.dataTransfer);
        enqueueUploads(extracted);
      }}
    >
      {/* Drag & Drop Full-Window Overlay */}
      {draggingOver && canUploadInCurrentView && (
        <div
          onDragLeave={() => setDraggingOver(false)}
          className="fixed inset-4 z-50 rounded-3xl border-2 border-dashed border-indigo-400 bg-indigo-950/80 backdrop-blur-sm flex flex-col items-center justify-center pointer-events-none"
        >
          <UploadCloud className="w-14 h-14 text-indigo-300 mb-3" />
          <p className="text-lg font-semibold text-white">
            Drop files or entire folders to upload
          </p>
          <p className="text-xs text-indigo-200 mt-1">
            Resumable 16 MiB chunked transfer with automatic SHA-256 verification
          </p>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-4 right-4 z-50 px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-xs text-white shadow-xl">
          {toast}
        </div>
      )}

      {/* Hidden File & Directory Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []).map((file) => ({
            file,
            relativeDir: '',
          }));
          enqueueUploads(files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        // @ts-expect-error webkitdirectory is standard across desktop browsers
        webkitdirectory="true"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []).map((file) => {
            const rel = (file as any).webkitRelativePath || '';
            const parts = rel.split('/');
            const relativeDir = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
            return { file, relativeDir };
          });
          enqueueUploads(files);
          e.target.value = '';
        }}
      />

      {/* Left Sidebar */}
      <aside className="w-64 surface border-r border-white/[0.06] flex flex-col shrink-0">
        <div className="p-4 border-b border-white/[0.06] flex items-center gap-3">
          <BrandMark />
          <div className="min-w-0">
            <div className="text-white text-[17px] font-semibold tracking-[0.12em] leading-tight">HERMES</div>
            <div
              className="mt-0.5 inline-flex items-center gap-1.5 text-[12px] text-emerald-300/90 font-mono truncate"
              title="Your verified internal IP"
            >
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 animate-ping" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
              </span>
              {clientIp || 'LAN verified'}
            </div>
          </div>
        </div>

        {/* Upload & Create Buttons */}
        <div className="p-3 space-y-2 border-b border-white/[0.06]">
          <div className="grid grid-cols-2 gap-1.5">
            <button
              disabled={!canUploadInCurrentView}
              onClick={() => fileInputRef.current?.click()}
              className="btn-primary"
            >
              <Upload className="w-4 h-4" />
              <span>Upload</span>
            </button>
            <button
              disabled={!canUploadInCurrentView}
              onClick={() => folderInputRef.current?.click()}
              className="btn-secondary"
            >
              <FolderUp className="w-4 h-4" />
              <span>Folder</span>
            </button>
          </div>
          <button
            disabled={!canUploadInCurrentView || permissionRank(folderPermission) < 3}
            onClick={handleCreateFolder}
            className="btn-ghost w-full border border-dashed border-white/[0.1] hover:border-white/20"
          >
            <FolderPlus className="w-4 h-4 text-amber-300" />
            <span>New folder</span>
          </button>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto p-2.5 space-y-0.5 text-[13.5px]">
          <button
            onClick={() => {
              setSection('my_files');
              setActiveTeamDrive(null);
              setCurrentParentId(null);
            }}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium ${
              section === 'my_files'
                ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 shadow-[0_0_18px_-8px_rgba(99,102,241,0.8)]'
                : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <Folder className="w-4 h-4 text-amber-400" />
            <span>My Files</span>
          </button>

          {/* Team Drives Subsection */}
          {teamDrives.length > 0 && (
            <div className="pt-2 pb-1">
              <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Team Drives
              </div>
              {teamDrives.map((td) => {
                const active = section === 'team_drive' && activeTeamDrive?.id === td.id;
                return (
                  <button
                    key={td.id}
                    onClick={() => {
                      setSection('team_drive');
                      setActiveTeamDrive(td);
                      setCurrentParentId(null);
                    }}
                    className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium ${
                      active
                        ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 shadow-[0_0_18px_-8px_rgba(99,102,241,0.8)]'
                        : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
                    }`}
                  >
                    <FolderKanban className="w-4 h-4 text-sky-400 shrink-0" />
                    <span className="truncate">{td.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          <button
            onClick={() => {
              setSection('shared_with_me');
              setCurrentParentId(null);
            }}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium ${
              section === 'shared_with_me'
                ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 shadow-[0_0_18px_-8px_rgba(99,102,241,0.8)]'
                : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <Users className="w-4 h-4 text-emerald-400" />
            <span>Shared with Me</span>
          </button>

          <button
            onClick={() => {
              setSection('starred');
              setCurrentParentId(null);
            }}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium ${
              section === 'starred'
                ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 shadow-[0_0_18px_-8px_rgba(99,102,241,0.8)]'
                : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <Star className="w-4 h-4 text-yellow-400" />
            <span>Starred</span>
          </button>

          <button
            onClick={() => {
              setSection('links');
              setCurrentParentId(null);
            }}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium ${
              section === 'links'
                ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 shadow-[0_0_18px_-8px_rgba(99,102,241,0.8)]'
                : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <Link2 className="w-4 h-4 text-cyan-400" />
            <span>Internal Links</span>
          </button>

          <button
            onClick={() => setSection('tokens')}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium ${
              section === 'tokens'
                ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 shadow-[0_0_18px_-8px_rgba(99,102,241,0.8)]'
                : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <KeyRound className="w-4 h-4 text-purple-400" />
            <span>CLI & API Tokens</span>
          </button>

          <button
            onClick={() => {
              setSection('trash');
              setCurrentParentId(null);
            }}
            className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium ${
              section === 'trash'
                ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 shadow-[0_0_18px_-8px_rgba(99,102,241,0.8)]'
                : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <Trash2 className="w-4 h-4 text-rose-400" />
            <span>Trash</span>
          </button>

          {user.role === 'admin' && (
            <div className="pt-2">
              <button
                onClick={() => setSection('admin')}
                className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium ${
                  section === 'admin'
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'text-amber-300/80 hover:bg-slate-800/60'
                }`}
              >
                <Shield className="w-4 h-4" />
                <span>Admin Console</span>
              </button>
            </div>
          )}
        </nav>

        {/* Storage Quota & Account Footer */}
        <div className="p-3.5 border-t border-white/[0.07] space-y-3 text-xs">
          <div>
            <div className="flex justify-between text-[11px] text-slate-400 mb-1">
              <span>Personal Storage</span>
              <span>
                {formatBytes(user.used_bytes)} / {formatBytes(user.quota_bytes)}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full ${quotaPct > 90 ? 'bg-rose-500' : 'bg-indigo-500'}`}
                style={{ width: `${quotaPct}%` }}
              />
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <button
              onClick={openProfile}
              title="Edit profile"
              className="relative shrink-0 group/avatar w-9 h-9 rounded-full overflow-hidden border border-white/10 bg-white/[0.05] flex items-center justify-center"
            >
              {avatarUrl(user) ? (
                <img src={avatarUrl(user)!} alt="" className="w-full h-full object-cover" />
              ) : (
                <span className="text-[13px] font-semibold text-indigo-300">
                  {(user.display_name || user.username).trim().charAt(0).toUpperCase()}
                </span>
              )}
              <span className="absolute inset-0 bg-black/55 opacity-0 group-hover/avatar:opacity-100 transition-opacity flex items-center justify-center">
                <Pencil className="w-3.5 h-3.5 text-white" />
              </span>
            </button>
            <button onClick={openProfile} className="min-w-0 flex-1 text-left" title="Edit profile">
              <div className="font-medium text-white truncate">{user.display_name}</div>
              <div className="text-[11px] text-slate-500 truncate">
                @{user.username} ({user.role})
              </div>
            </button>
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => {
                  setCpCurrent('');
                  setCpNew('');
                  setCpConfirm('');
                  setChangePwOpen(true);
                }}
                title="Change password"
                className="p-2 rounded-lg hover:bg-white/[0.07] text-slate-400 hover:text-indigo-400"
              >
                <KeyRound className="w-4 h-4" />
              </button>
              <button
                onClick={handleLogout}
                title="Sign out"
                className="p-2 rounded-lg hover:bg-white/[0.07] text-slate-400 hover:text-rose-400"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Search & Action Header */}
        <header className="h-16 px-6 py-3 border-b border-white/[0.06] surface flex items-center justify-between gap-4 shrink-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (searchInput.trim()) {
                setSection('search');
              }
            }}
            className="flex-1 max-w-lg relative"
          >
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search filenames or SHA-256 checksum prefix across drives..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-black/30 border border-white/[0.08] text-[13.5px] text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500/70 focus:ring-2 focus:ring-indigo-500/20 transition-shadow"
            />
          </form>

          <div className="flex items-center gap-2.5 text-xs">
            {canUploadInCurrentView && (
              <CustomSelect
                value={conflictPolicy}
                onChange={(val) => setConflictPolicy(val as any)}
                title="Duplicate upload behavior"
                className="w-56"
                buttonClassName="bg-slate-900 py-1.5"
                minMenuWidth={260}
                options={[
                  {
                    value: 'auto_rename',
                    label: 'Duplicates: Auto-Rename',
                    description: 'Appends (1), (2) when filename exists',
                  },
                  {
                    value: 'overwrite',
                    label: 'Duplicates: New Version',
                    description: 'Updates file & preserves v1, v2 history',
                  },
                ]}
              />
            )}

            <button
              onClick={() => void loadExplorerContent()}
              className="p-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] hover:bg-white/[0.08] text-slate-300 hover:text-white transition-colors"
              title="Refresh"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>

            <div className="flex rounded-xl border border-white/[0.08] overflow-hidden bg-white/[0.04]">
              <button
                onClick={() => setViewMode('table')}
                className={`p-2 ${viewMode === 'table' ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
                title="Table view"
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setViewMode('grid')}
                className={`p-2 ${viewMode === 'grid' ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
                title="Grid view"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </header>

        {/* Sub-view Body */}
        <div className="flex-1 overflow-y-auto">
          {section === 'tokens' ? (
            <TokensView />
          ) : section === 'admin' && user.role === 'admin' ? (
            <AdminConsole onTeamDrivesChanged={refreshSession} />
          ) : section === 'links' ? (
            <div className="p-6 max-w-5xl mx-auto space-y-4">
              <h2 className="text-base font-semibold text-white">Active Internal Network Share Links</h2>
              <div className="rounded-2xl border border-white/[0.07] surface-raised overflow-x-auto">
                <table className="w-full text-left text-[13.5px]">
                  <thead className="bg-black/20 text-slate-400 text-[12px] uppercase tracking-wider border-b border-white/[0.07]">
                    <tr>
                      <th className="px-4 py-3">Item</th>
                      <th className="px-4 py-3">Internal URL</th>
                      <th className="px-4 py-3">Mode & Limits</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {myLinks.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-10 text-center text-slate-500">
                          No active internal share links. Click Share on any file or folder to create one.
                        </td>
                      </tr>
                    ) : (
                      myLinks.map((lk) => {
                        const url = `${window.location.origin}/s/${lk.token}`;
                        return (
                          <tr key={lk.id}>
                            <td className="px-4 py-3 font-medium text-white">
                              {lk.node_name}{' '}
                              {lk.label && <span className="text-slate-500">({lk.label})</span>}
                            </td>
                            <td className="px-4 py-3 font-mono text-indigo-300">{url}</td>
                            <td className="px-4 py-3 text-slate-400">
                              {lk.permission === 'uploader' ? 'Drop-Folder' : 'Download'} • DLs:{' '}
                              {lk.download_count}
                              {lk.max_downloads ? `/${lk.max_downloads}` : ''}
                              {lk.has_password ? ' • PW' : ''}
                            </td>
                            <td className="px-4 py-3 text-right space-x-2">
                              <button
                                onClick={async () => {
                                  await copyToClipboard(url);
                                  setCopiedLinkToken(lk.token);
                                  setTimeout(() => setCopiedLinkToken(''), 2000);
                                }}
                                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1"
                              >
                                {copiedLinkToken === lk.token ? (
                                  <Check className="w-3 h-3 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>Copy</span>
                              </button>
                              <button
                                onClick={async () => {
                                  await apiFetch(`/api/v1/share-links/${lk.id}`, { method: 'DELETE' });
                                  await loadExplorerContent();
                                }}
                                className="px-2.5 py-1 rounded bg-rose-950/60 hover:bg-rose-900 text-rose-300"
                              >
                                Revoke
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="p-6 space-y-4">
              {/* Breadcrumb & Section Header Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center flex-wrap gap-1.5 text-[17px] font-semibold tracking-tight">
                  <button
                    onClick={() => setCurrentParentId(null)}
                    className="text-white hover:text-indigo-300 transition-colors"
                  >
                    {section === 'my_files' && 'My Files'}
                    {section === 'team_drive' && (activeTeamDrive?.name || 'Team Drive')}
                    {section === 'shared_with_me' && 'Shared with Me'}
                    {section === 'starred' && 'Starred Items'}
                    {section === 'trash' && 'Trash'}
                    {section === 'search' && `Search: "${searchInput}"`}
                  </button>

                  {breadcrumbs.map((bc) => (
                    <React.Fragment key={bc.id}>
                      <ChevronRight className="w-4 h-4 text-slate-600" />
                      <button
                        onClick={() => setCurrentParentId(bc.id)}
                        className="text-slate-300 hover:text-white"
                      >
                        {bc.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  {section === 'team_drive' &&
                    activeTeamDrive &&
                    permissionRank(activeTeamDrive.effective_permission) >= 4 && (
                      <button
                        onClick={() => void openTeamDriveMembers(activeTeamDrive)}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1.5"
                      >
                        <Users className="w-3.5 h-3.5 text-sky-400" />
                        <span>Manage Members</span>
                      </button>
                    )}

                  {currentParentId && (
                    <a
                      href={`/api/v1/vfs/folders/${currentParentId}/archive.zip`}
                      className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Folder (.zip)</span>
                    </a>
                  )}

                  {section === 'trash' && items.length > 0 && (
                    <button
                      onClick={handleEmptyTrash}
                      className="px-3 py-1.5 rounded-xl bg-rose-950/70 hover:bg-rose-900 border border-rose-800 text-xs text-rose-200 inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Empty Personal Trash</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Empty State */}
              {loadingItems ? (
                <div className="py-24 text-center text-slate-500 text-sm">Loading…</div>
              ) : items.length === 0 ? (
                <div className="py-24 rounded-2xl border border-dashed border-white/[0.08] bg-white/[0.015] text-center flex flex-col items-center gap-4">
                  <div className="w-16 h-16 rounded-2xl surface-raised border border-white/[0.06] flex items-center justify-center">
                    <Folder className="w-7 h-7 text-indigo-300/80" />
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-base text-white font-semibold">Nothing here yet</p>
                    {canUploadInCurrentView && (
                      <p className="text-[13.5px] text-slate-400 max-w-sm mx-auto leading-relaxed">
                        Drag &amp; drop files or entire directories anywhere on this window, or use the Upload buttons on the left.
                      </p>
                    )}
                  </div>
                </div>
              ) : viewMode === 'table' ? (
                <div className="rounded-2xl border border-white/[0.07] surface-raised overflow-x-auto">
                  <table className="w-full text-left text-[13.5px]">
                    <thead className="bg-black/20 text-slate-400 text-[12px] uppercase tracking-wider border-b border-white/[0.07]">
                      <tr>
                        <th className="px-4 py-3">Name</th>
                        <th className="px-4 py-3">Size</th>
                        <th className="px-4 py-3">SHA-256</th>
                        <th className="px-4 py-3">Modified</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {items.map((item) => {
                        const canEdit = permissionRank(item.effective_permission) >= 3;
                        const canManage = permissionRank(item.effective_permission) >= 4;

                        return (
                          <tr
                            key={item.id}
                            className="hover:bg-white/[0.035] group transition-colors"
                          >
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-3">
                                {!item.is_trashed && (
                                  <button
                                    onClick={() => handleToggleStar(item)}
                                    className="text-slate-600 hover:text-yellow-400"
                                  >
                                    <Star
                                      className={`w-3.5 h-3.5 ${
                                        item.is_starred ? 'fill-yellow-400 text-yellow-400' : ''
                                      }`}
                                    />
                                  </button>
                                )}

                                <button
                                  onClick={() => {
                                    if (item.is_trashed) return;
                                    if (item.node_type === 'folder') {
                                      if (section === 'starred' || section === 'search') {
                                        if (item.team_drive_id) {
                                          const td = teamDrives.find((t) => t.id === item.team_drive_id);
                                          if (td) {
                                            setActiveTeamDrive(td);
                                            setSection('team_drive');
                                          }
                                        } else if (item.owner_id === user.id) {
                                          setSection('my_files');
                                        } else {
                                          setSection('shared_with_me');
                                        }
                                      }
                                      setCurrentParentId(item.id);
                                    } else {
                                      setInspectNodeId(item.id);
                                    }
                                  }}
                                  className="flex items-center gap-2.5 text-left min-w-0"
                                >
                                  <FileTile name={item.name} mime={item.mime_type} nodeType={item.node_type} />
                                  <span className="font-medium text-[14.5px] text-slate-50 truncate max-w-xs sm:max-w-md">
                                    {item.name}
                                  </span>
                                  {item.node_type === 'file' && item.version_num > 1 && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-indigo-300">
                                      v{item.version_num}
                                    </span>
                                  )}
                                  {((item.share_count || 0) > 0 || (item.link_count || 0) > 0) && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-950/80 border border-emerald-800/60 text-[10px] text-emerald-300">
                                      Shared
                                    </span>
                                  )}
                                </button>
                              </div>
                            </td>

                            <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                              {item.node_type === 'file' ? formatBytes(item.size_bytes) : '—'}
                            </td>

                            <td className="px-4 py-3">
                              {item.sha256_hex ? (
                                <button
                                  onClick={async () => {
                                    await copyToClipboard(item.sha256_hex || '');
                                    setCopiedHashId(item.id);
                                    setTimeout(() => setCopiedHashId(''), 1500);
                                  }}
                                  title={`Click to copy full SHA-256: ${item.sha256_hex}`}
                                  className="px-2 py-0.5 rounded bg-slate-950 border border-white/[0.07] font-mono text-[11px] text-slate-400 hover:text-emerald-300 inline-flex items-center gap-1"
                                >
                                  <span>{item.sha256_hex.slice(0, 10)}…</span>
                                  {copiedHashId === item.id ? (
                                    <Check className="w-3 h-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>

                            <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                              {formatDateTime(item.is_trashed ? item.trashed_at : item.updated_at)}
                            </td>

                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              {item.is_trashed ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    onClick={() => handleRestoreNode(item)}
                                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-emerald-600 text-slate-200 inline-flex items-center gap-1"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Restore</span>
                                  </button>
                                  {canManage && (
                                    <button
                                      onClick={() => handlePurgeNode(item)}
                                      className="px-2.5 py-1 rounded-lg bg-rose-950/70 hover:bg-rose-800 text-rose-200"
                                    >
                                      Delete Forever
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    onClick={() => setInspectNodeId(item.id)}
                                    title="Inspect & Preview"
                                    className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
                                  >
                                    <Info className="w-3.5 h-3.5" />
                                  </button>

                                  {item.node_type === 'file' ? (
                                    <a
                                      href={`/api/v1/files/${item.id}/download`}
                                      title="Download"
                                      className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                    </a>
                                  ) : (
                                    <a
                                      href={`/api/v1/vfs/folders/${item.id}/archive.zip`}
                                      title="Download Folder (.zip)"
                                      className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                    </a>
                                  )}

                                  <button
                                    onClick={() =>
                                      setShareTarget({
                                        id: item.id,
                                        name: item.name,
                                        nodeType: item.node_type,
                                      })
                                    }
                                    title="Share with Colleagues or Create Internal Link"
                                    className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-indigo-400"
                                  >
                                    <Share2 className="w-3.5 h-3.5" />
                                  </button>

                                  {canEdit && (
                                    <>
                                      <button
                                        onClick={() => handleRenameNode(item)}
                                        title="Rename"
                                        className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
                                      >
                                        <Edit3 className="w-3.5 h-3.5" />
                                      </button>

                                      {item.node_type === 'file' && (
                                        <button
                                          onClick={() => handleDuplicateFile(item)}
                                          title="Make a Copy (zero disk duplication)"
                                          className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
                                        >
                                          <Copy className="w-3.5 h-3.5" />
                                        </button>
                                      )}

                                      <button
                                        onClick={() => handleTrashNode(item)}
                                        title="Move to Trash"
                                        className="p-1.5 rounded-lg hover:bg-rose-950/60 text-slate-400 hover:text-rose-400"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                /* Grid View */
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                  {items.map((item) => (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (item.is_trashed) return;
                        if (item.node_type === 'folder') {
                          setCurrentParentId(item.id);
                        } else {
                          setInspectNodeId(item.id);
                        }
                      }}
                      className="p-4 rounded-2xl bg-slate-900 border border-white/[0.07] hover:border-indigo-500/60 cursor-pointer transition flex flex-col justify-between gap-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        {item.node_type === 'folder' ? (
                          <Folder className="w-8 h-8 text-amber-400 shrink-0" />
                        ) : (
                          <FileText className="w-8 h-8 text-indigo-400 shrink-0" />
                        )}
                        {!item.is_trashed && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setShareTarget({
                                id: item.id,
                                name: item.name,
                                nodeType: item.node_type,
                              });
                            }}
                            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-indigo-400"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div>
                        <div className="text-sm font-medium text-white truncate">{item.name}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {item.node_type === 'file' ? formatBytes(item.size_bytes) : 'Folder'} •{' '}
                          {formatDateTime(item.updated_at)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Team Drive Membership Modal */}
      {tdMembersModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-slate-900 border border-white/[0.07] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">
                Members — {tdMembersModal.name}
              </h3>
              <button
                onClick={() => setTdMembersModal(null)}
                className="text-xs text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!tdTargetChoice) return;
                const [kind, id] = tdTargetChoice.split(':');
                await apiFetch(`/api/v1/team-drives/${tdMembersModal.id}/members`, {
                  method: 'POST',
                  body: JSON.stringify({
                    target_type: kind,
                    target_user_id: kind === 'user' ? id : undefined,
                    target_group_id: kind === 'group' ? id : undefined,
                    permission: tdTargetPerm,
                  }),
                });
                setTdTargetChoice('');
                await openTeamDriveMembers(tdMembersModal);
              }}
              className="flex flex-wrap gap-2 items-center text-xs"
            >
              <CustomSelect
                value={tdTargetChoice}
                onChange={setTdTargetChoice}
                searchable
                placeholder="Select user or group..."
                searchPlaceholder="Search users or groups..."
                className="flex-1 min-w-[200px]"
                minMenuWidth={260}
                options={[
                  ...dirTargets.groups.map(
                    (g): SelectOption => ({
                      value: `group:${g.id}`,
                      label: g.name,
                      badge: 'Group',
                      group: 'Internal Groups',
                    })
                  ),
                  ...dirTargets.users.map(
                    (u): SelectOption => ({
                      value: `user:${u.id}`,
                      label: u.display_name,
                      description: `@${u.username}`,
                      group: 'Internal Users',
                    })
                  ),
                ]}
              />
              <CustomSelect
                value={tdTargetPerm}
                onChange={(val) => setTdTargetPerm(val as any)}
                className="w-36"
                minMenuWidth={240}
                options={[
                  { value: 'viewer', label: 'Viewer', description: 'Browse & download only' },
                  { value: 'uploader', label: 'Uploader', description: 'Drop files without deleting' },
                  { value: 'editor', label: 'Editor', description: 'Upload, rename & organize' },
                  { value: 'manager', label: 'Manager', description: 'Full drive & member control' },
                ]}
              />
              <button
                type="submit"
                disabled={!tdTargetChoice}
                className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium"
              >
                Assign
              </button>
            </form>

            <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
              {tdMembers.map((m) => (
                <div
                  key={m.id}
                  className="px-3.5 py-2.5 rounded-xl bg-slate-950 border border-white/[0.07] flex items-center justify-between"
                >
                  <div>
                    <div className="font-medium text-white">{m.target_name}</div>
                    <div className="text-[11px] text-slate-500">{m.target_subtext}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-indigo-300 capitalize">
                      {m.permission}
                    </span>
                    <button
                      onClick={async () => {
                        await apiFetch(
                          `/api/v1/team-drives/${tdMembersModal.id}/members/${m.id}`,
                          { method: 'DELETE' }
                        );
                        await openTeamDriveMembers(tdMembersModal);
                      }}
                      className="text-slate-400 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Change Own Password Modal */}
      {profileOpen && user && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <input
            ref={avatarInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              void handleAvatarFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <form
            onSubmit={handleSaveProfile}
            className="w-full max-w-md surface-raised border border-white/[0.08] rounded-2xl p-6 space-y-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">Edit Profile</h3>
              <span className="text-[12px] text-slate-500">@{user.username}</span>
            </div>

            {/* Avatar */}
            <div className="flex items-center gap-4">
              <div className="relative w-20 h-20 rounded-full overflow-hidden border border-white/10 bg-white/[0.05] flex items-center justify-center shrink-0">
                {avatarUrl(user) ? (
                  <img src={avatarUrl(user)!} alt="" className="w-full h-full object-cover" />
                ) : (
                  <UserRound className="w-9 h-9 text-slate-500" />
                )}
              </div>
              <div className="space-y-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => avatarInputRef.current?.click()}
                    className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[13px] font-medium inline-flex items-center gap-1.5"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Upload</span>
                  </button>
                  {user.has_avatar && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveAvatar()}
                      className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-slate-200 text-[13px]"
                    >
                      Remove
                    </button>
                  )}
                </div>
                <p className="text-[12px] text-slate-500">PNG, JPG, WEBP or GIF · max 2 MB</p>
              </div>
            </div>

            {/* Display name */}
            <div>
              <label className="block text-[13px] text-slate-400 mb-1.5">Display Name</label>
              <input
                value={pfName}
                onChange={(e) => setPfName(e.target.value)}
                maxLength={120}
                required
                className="w-full px-3 py-2.5 rounded-xl bg-black/30 border border-white/[0.08] text-slate-100 focus:outline-none focus:border-indigo-500/70 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            {/* Bio */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[13px] text-slate-400">Bio</label>
                <span className="text-[11px] text-slate-600 tabular-nums">{pfBio.length}/500</span>
              </div>
              <textarea
                value={pfBio}
                onChange={(e) => setPfBio(e.target.value.slice(0, 500))}
                rows={4}
                placeholder="Tell your team a little about yourself…"
                className="w-full px-3 py-2.5 rounded-xl bg-black/30 border border-white/[0.08] text-slate-100 placeholder-slate-600 resize-none focus:outline-none focus:border-indigo-500/70 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setProfileOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-[13px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={pfSaving}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-[13px] font-medium"
              >
                {pfSaving ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {changePwOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (cpNew !== cpConfirm) {
                showToast('New passwords do not match');
                return;
              }
              try {
                await apiFetch('/api/v1/auth/change-password', {
                  method: 'POST',
                  body: JSON.stringify({
                    current_password: cpCurrent,
                    new_password: cpNew,
                  }),
                });
                setChangePwOpen(false);
                showToast('Password updated successfully');
              } catch (err) {
                showToast(err instanceof ApiError ? err.message : 'Failed to update password');
              }
            }}
            className="w-full max-w-sm bg-slate-900 border border-white/[0.07] rounded-2xl p-6 space-y-4 text-xs"
          >
            <h3 className="text-sm font-semibold text-white">Change Account Password</h3>
            <div>
              <label className="block text-slate-400 mb-1">Current Password</label>
              <PasswordInput
                required
                autoFocus
                value={cpCurrent}
                onChange={(e) => setCpCurrent(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-white/[0.07] text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">New Password (min 10 chars)</label>
              <PasswordInput
                required
                minLength={10}
                value={cpNew}
                onChange={(e) => setCpNew(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-white/[0.07] text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Confirm New Password</label>
              <PasswordInput
                required
                minLength={10}
                value={cpConfirm}
                onChange={(e) => setCpConfirm(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-white/[0.07] text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setChangePwOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
              >
                Update Password
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Slide-Over File Inspector & Preview Drawer */}
      <InspectorDrawer
        nodeId={inspectNodeId}
        onClose={() => setInspectNodeId(null)}
        onOpenShare={(id, name, nodeType) => setShareTarget({ id, name, nodeType })}
        onChanged={loadExplorerContent}
      />

      {/* Unified Sharing & Internal Link Modal */}
      <ShareModal
        target={shareTarget}
        onClose={() => setShareTarget(null)}
        onUpdated={loadExplorerContent}
      />

      {/* Resumable Chunked Upload Queue Drawer */}
      <TransferDrawer
        jobs={uploadJobs}
        onPause={handlePauseUpload}
        onResume={handleResumeUpload}
        onCancel={handleCancelUpload}
        onClearFinished={() =>
          setUploadJobs((prev) => prev.filter((j) => j.status !== 'completed'))
        }
      />
    </div>
  );
};
