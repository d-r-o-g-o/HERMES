import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UploadCloud } from 'lucide-react';
import type { ItemActions, ShareTarget } from '../actions';
import { apiFetch, ApiError } from '../api/client';
import { useUploads } from '../hooks/useUploads';
import { useRoute, type Route } from '../router';
import type {
  AccessLevel,
  Breadcrumb,
  ConflictPolicy,
  MeResponse,
  NodeItem,
  ShareLinkEntry,
  TeamDrive,
} from '../types';
import type { SearchFilter } from '../utils/fileKind';
import { extractDroppedItems, formatBytes, permissionRank, type DroppedFileEntry } from '../utils/format';
import { loadPrefs, savePrefs, type Prefs } from '../utils/prefs';
import { AdminConsole } from './AdminConsole';
import { AppSidebar } from './AppSidebar';
import { DeveloperTokensView } from './DeveloperTokensView';
import { DriveWorkspace, type ViewMode } from './DriveWorkspace';
import { useFeedback } from './Feedback';
import { FileInspectorDrawer } from './FileInspectorDrawer';
import { FilePreviewModal } from './FilePreviewModal';
import { GlobalHeader } from './GlobalHeader';
import { LinksView } from './LinksView';
import { NodeBrowserModal } from './NodeBrowserModal';
import { ReportModal } from './ReportModal';
import { SearchModal } from './SearchModal';
import { SettingsView } from './SettingsView';
import { SharedWithMeView } from './SharedWithMeView';
import { ShareModal } from './ShareModal';
import { StarredView } from './StarredView';
import { TeamDriveMembersModal } from './TeamDriveMembersModal';
import { TransferDrawer } from './TransferDrawer';
import { TrashView } from './TrashView';
import { VersionHistoryDrawer } from './VersionHistoryDrawer';
import { Alert } from './ui';

interface Listing {
  items: NodeItem[];
  breadcrumbs: Breadcrumb[];
  permission: AccessLevel;
}

const EMPTY: Listing = { items: [], breadcrumbs: [], permission: 'none' };

function listingUrl(route: Route): string | null {
  switch (route.name) {
    case 'files':
      return `/api/v1/vfs/list${route.folderId ? `?parent_id=${encodeURIComponent(route.folderId)}` : ''}`;
    case 'drive':
      return route.folderId
        ? `/api/v1/vfs/list?parent_id=${encodeURIComponent(route.folderId)}`
        : `/api/v1/vfs/list?team_drive_id=${encodeURIComponent(route.driveId)}`;
    case 'shared':
      return route.folderId
        ? `/api/v1/vfs/list?parent_id=${encodeURIComponent(route.folderId)}`
        : '/api/v1/shares/shared-with-me';
    case 'starred':
      return '/api/v1/vfs/starred';
    case 'trash':
      return '/api/v1/vfs/trash';
    case 'search':
      return `/api/v1/vfs/search?q=${encodeURIComponent(route.query)}`;
    default:
      return null;
  }
}

const folderOf = (route: Route) => ('folderId' in route ? route.folderId ?? null : null);
const plural = (items: NodeItem[]) => (items.length === 1 ? `“${items[0].name}”` : `${items.length} items`);

export const Workspace: React.FC<{
  me: MeResponse;
  refreshSession: () => Promise<void>;
  onLogout: () => void;
}> = ({ me, refreshSession, onLogout }) => {
  const { user, capabilities } = me;
  const { toast, confirm, prompt } = useFeedback();
  const [route, navigate] = useRoute();

  // --- Data ------------------------------------------------------------------

  const [listing, setListing] = useState<Listing>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [links, setLinks] = useState<ShareLinkEntry[]>([]);
  const [sharedCount, setSharedCount] = useState(0);
  const [openReports, setOpenReports] = useState(0);
  const [teamDrives, setTeamDrives] = useState<TeamDrive[]>([]);
  const [revision, setRevision] = useState(0);
  const [avatarVersion, setAvatarVersion] = useState(0);

  const url = listingUrl(route);
  const urlRef = useRef(url);
  urlRef.current = url;

  const loadListing = useCallback(async () => {
    const requested = urlRef.current;
    if (!requested) return setLoading(false);
    setLoading(true);
    try {
      const res = await apiFetch<{ items: NodeItem[]; breadcrumbs?: Breadcrumb[]; effective_permission?: AccessLevel }>(requested);
      // The user may have moved on while this was in flight.
      if (urlRef.current !== requested) return;
      setListing({
        items: res.items || [],
        breadcrumbs: res.breadcrumbs || [],
        permission: res.effective_permission || 'none',
      });
      setLoadError('');
    } catch (err) {
      if (urlRef.current !== requested) return;
      setListing(EMPTY);
      setLoadError(err instanceof ApiError ? err.message : 'Failed to load items. Check your connection and refresh.');
    }
    setLoading(false);
  }, []);

  const loadSidebar = useCallback(async () => {
    const quiet = <T,>(path: string) => apiFetch<T>(path).catch(() => null);
    const [drives, shared, mine, reports] = await Promise.all([
      quiet<{ team_drives: TeamDrive[] }>('/api/v1/team-drives'),
      quiet<{ items: NodeItem[] }>('/api/v1/shares/shared-with-me'),
      quiet<{ links: ShareLinkEntry[] }>('/api/v1/share-links'),
      user.role === 'admin' ? quiet<{ open_count: number }>('/api/v1/admin/reports?limit=1') : null,
    ]);
    if (drives) setTeamDrives(drives.team_drives || []);
    if (shared) setSharedCount((shared.items || []).length);
    if (mine) setLinks(mine.links || []);
    if (reports) setOpenReports(reports.open_count);
  }, [user.role]);

  useEffect(() => {
    setListing(EMPTY);
    setLoadError('');
    void loadListing();
  }, [url, loadListing]);

  useEffect(() => {
    void loadSidebar();
  }, [loadSidebar]);

  /** Re-reads everything on screen after a change. */
  const refresh = useCallback(async () => {
    setRevision((r) => r + 1);
    await Promise.all([loadListing(), loadSidebar(), refreshSession()]);
  }, [loadListing, loadSidebar, refreshSession]);

  // --- View state ------------------------------------------------------------

  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [conflictPolicy, setConflictPolicy] = useState<ConflictPolicy>(
    prefs.conflictPolicy || capabilities.default_conflict_policy
  );
  const [navOpen, setNavOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [searchFilter, setSearchFilter] = useState<SearchFilter | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [versionsId, setVersionsId] = useState<string | null>(null);
  const [share, setShare] = useState<{ target: ShareTarget; tab: 'people' | 'links' } | null>(null);
  const [moving, setMoving] = useState<NodeItem[] | null>(null);
  const [reporting, setReporting] = useState<ShareTarget | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);

  const go = useCallback(
    (next: Route, inspect: string | null = null) => {
      navigate(next);
      setNavOpen(false);
      setInspectId(inspect);
    },
    [navigate]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!document.querySelector('[role=dialog]')) setSearchFilter('all');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const updatePrefs = (next: Prefs) => {
    setPrefs(next);
    savePrefs(next);
    if (next.conflictPolicy) setConflictPolicy(next.conflictPolicy);
  };

  // --- Uploads ---------------------------------------------------------------

  const uploads = useUploads(capabilities.chunk_size_bytes, () => void refresh());
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const isFolderView = route.name === 'files' || route.name === 'drive' || (route.name === 'shared' && !!route.folderId);
  const canUpload = isFolderView && permissionRank(listing.permission) >= 2;
  const canCreateFolder = isFolderView && permissionRank(listing.permission) >= 3;
  const activeUploads = uploads.jobs.filter((j) => j.status === 'uploading' || j.status === 'queued').length;
  const failedUploads = uploads.jobs.filter((j) => j.status === 'error').length;

  const startUploads = (entries: DroppedFileEntry[]) => {
    if (!canUpload || entries.length === 0) return;
    uploads.enqueue(entries, {
      parentId: folderOf(route),
      teamDriveId: route.name === 'drive' ? route.driveId : null,
      conflictPolicy,
      existingNames: new Set(listing.items.map((i) => i.name.toLowerCase())),
    });
    setQueueOpen(true);
  };

  // --- Item actions ----------------------------------------------------------

  /** Applies one request per item, reports once, and refreshes even after a partial failure. */
  const applyToEach = async (items: NodeItem[], request: (item: NodeItem) => Promise<unknown>, done: string) => {
    const failures: string[] = [];
    for (const item of items) {
      try {
        await request(item);
      } catch (err) {
        failures.push(`${item.name}: ${err instanceof ApiError ? err.message : 'request failed'}`);
      }
    }
    toast(
      failures.length === 0
        ? done
        : `${failures.length} of ${items.length} failed. ${failures[0]}`
    );
    await refresh();
    return failures.length === 0;
  };

  const folderRoute = (item: NodeItem, folderId: string | null): Route => {
    if (item.team_drive_id) return { name: 'drive', driveId: item.team_drive_id, folderId };
    if (item.owner_id === user.id) return { name: 'files', folderId };
    return { name: 'shared', folderId };
  };

  const actions: ItemActions = {
    open: (item) => {
      if (item.node_type === 'file') setInspectId(item.id);
      else if (isFolderView) go({ ...route, folderId: item.id } as Route);
      else go(folderRoute(item, item.id));
    },
    inspect: setInspectId,
    preview: setPreviewId,
    versions: setVersionsId,
    report: setReporting,
    share: (target, tab = 'people') => setShare({ target, tab }),
    star: (items, starred) =>
      void applyToEach(
        items.filter((i) => Boolean(i.is_starred) !== starred),
        (i) => apiFetch(`/api/v1/vfs/nodes/${i.id}/star`, { method: starred ? 'POST' : 'DELETE' }),
        starred ? `Starred ${plural(items)}` : `Removed star from ${plural(items)}`
      ),
    rename: async (item) => {
      const name = await prompt({
        title: `Rename ${item.node_type}`,
        label: 'Name',
        initial: item.name,
        confirmLabel: 'Rename',
      });
      if (!name || name === item.name) return;
      await applyToEach(
        [item],
        (i) => apiFetch(`/api/v1/vfs/nodes/${i.id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
        `Renamed to “${name}”`
      );
    },
    move: setMoving,
    duplicate: (item) =>
      void applyToEach(
        [item],
        (i) =>
          apiFetch(`/api/v1/vfs/nodes/${i.id}/copy`, {
            method: 'POST',
            body: JSON.stringify({ parent_id: i.parent_id, team_drive_id: i.team_drive_id }),
          }),
        `Copied “${item.name}”`
      ),
    trash: (items) => {
      if (items.some((i) => i.id === inspectId)) setInspectId(null);
      void applyToEach(
        items,
        (i) => apiFetch(`/api/v1/vfs/nodes/${i.id}/trash`, { method: 'POST' }),
        `Moved ${plural(items)} to Trash`
      );
    },
    restore: (items) =>
      void applyToEach(
        items,
        (i) => apiFetch(`/api/v1/vfs/nodes/${i.id}/restore`, { method: 'POST' }),
        `Restored ${plural(items)}`
      ),
    purge: async (items) => {
      const ok = await confirm({
        title: 'Delete forever?',
        body: (
          <>
            <strong className="text-ink">{plural(items)}</strong> will be permanently deleted, including every earlier
            version. This cannot be undone.
          </>
        ),
        confirmLabel: 'Delete Forever',
        danger: true,
      });
      if (!ok) return;
      await applyToEach(
        items,
        (i) => apiFetch(`/api/v1/vfs/nodes/${i.id}`, { method: 'DELETE' }),
        `Permanently deleted ${plural(items)}`
      );
    },
  };

  const createFolder = async () => {
    const name = await prompt({ title: 'New folder', label: 'Folder name', confirmLabel: 'Create Folder' });
    if (!name) return;
    const parentId = folderOf(route);
    try {
      await apiFetch('/api/v1/vfs/folders', {
        method: 'POST',
        body: JSON.stringify({
          name,
          parent_id: parentId,
          team_drive_id: !parentId && route.name === 'drive' ? route.driveId : null,
        }),
      });
      await refresh();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to create folder');
    }
  };

  const emptyTrash = async () => {
    const mine = listing.items.filter((i) => i.space_type === 'personal' && (!i.removed_by_admin || user.role === 'admin'));
    const bytes = mine.reduce((sum, i) => sum + i.size_bytes, 0);
    const ok = await confirm({
      title: 'Empty Trash?',
      body: `${mine.length} personal item${mine.length === 1 ? '' : 's'}${
        bytes ? ` (${formatBytes(bytes)} in files)` : ''
      } will be permanently deleted. This cannot be undone.`,
      confirmLabel: 'Empty Trash',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch('/api/v1/vfs/trash', { method: 'DELETE' });
      toast('Trash emptied');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to empty Trash');
    }
    await refresh();
  };

  const canPurge = (item: NodeItem) => {
    if (user.role === 'admin') return true;
    if (item.space_type === 'personal') return item.owner_id === user.id;
    const drive = teamDrives.find((t) => t.id === item.team_drive_id);
    return permissionRank(drive?.effective_permission) >= 4;
  };

  // --- Render ----------------------------------------------------------------

  const drive = route.name === 'drive' ? teamDrives.find((t) => t.id === route.driveId) : undefined;
  const avatarUrl = user.has_avatar ? `/api/v1/users/${user.id}/avatar?v=${user.avatar_updated_at || ''}:${avatarVersion}` : null;
  const closeInspector = useCallback(() => setInspectId(null), []);
  const transferSummary = useMemo(
    () => ({ active: activeUploads, failed: failedUploads }),
    [activeUploads, failedUploads]
  );

  const sidebar = (
    <AppSidebar
      user={user}
      avatarUrl={avatarUrl}
      clientIp={me.client_ip}
      route={route}
      navigate={go}
      teamDrives={teamDrives}
      sharedCount={sharedCount}
      linkCount={links.length}
      openReports={openReports}
      canUpload={canUpload}
      canCreateFolder={canCreateFolder}
      onUploadFiles={() => fileInput.current?.click()}
      onUploadFolder={() => folderInput.current?.click()}
      onNewFolder={createFolder}
      onLogout={onLogout}
    />
  );

  const viewProps = { items: listing.items, loading, viewMode, onViewMode: setViewMode, inspectId, actions };

  const renderView = () => {
    switch (route.name) {
      case 'tokens':
        return <DeveloperTokensView revision={revision} />;
      case 'settings':
        return (
          <SettingsView
            user={user}
            avatarUrl={avatarUrl}
            prefs={prefs}
            serverPolicy={capabilities.default_conflict_policy}
            onPrefs={updatePrefs}
            onAvatarChanged={() => setAvatarVersion((v) => v + 1)}
            refreshSession={refreshSession}
          />
        );
      case 'admin':
        return user.role === 'admin' ? (
          <AdminConsole
            route={route}
            navigate={go}
            openReports={openReports}
            onReportsChanged={loadSidebar}
            currentUserId={user.id}
            clientIp={me.client_ip}
            revision={revision}
            onTeamDrivesChanged={loadSidebar}
          />
        ) : (
          <Alert className="m-6">This page is for administrators.</Alert>
        );
      case 'links':
        return <LinksView links={links} loading={loading} onChanged={refresh} onShare={(t) => actions.share(t, 'links')} />;
      case 'starred':
        return (
          <StarredView {...viewProps} onOpenParent={(item) => go(folderRoute(item, item.parent_id), item.id)} />
        );
      case 'trash':
        return (
          <TrashView
            items={listing.items}
            loading={loading}
            retentionDays={capabilities.trash_retention_days}
            isAdmin={user.role === 'admin'}
            canPurge={canPurge}
            actions={actions}
            onEmptyTrash={emptyTrash}
          />
        );
      case 'shared':
        if (!route.folderId) return <SharedWithMeView {...viewProps} />;
        break;
    }
    return (
      <DriveWorkspace
        key={route.name}
        {...viewProps}
        rootLabel={
          route.name === 'search'
            ? `Results for “${route.query}”`
            : route.name === 'drive'
            ? drive?.name || 'Team Drive'
            : route.name === 'shared'
            ? 'Shared with Me'
            : 'My Files'
        }
        isSearch={route.name === 'search'}
        folderId={folderOf(route)}
        breadcrumbs={listing.breadcrumbs}
        onNavigateFolder={(folderId) => go({ ...route, folderId } as Route)}
        canUpload={canUpload}
        conflictPolicy={conflictPolicy}
        onConflictPolicy={setConflictPolicy}
        transferSummary={transferSummary}
        onUploadFiles={() => fileInput.current?.click()}
        onManageMembers={
          drive && permissionRank(drive.effective_permission) >= 4 ? () => setMembersOpen(true) : undefined
        }
      />
    );
  };

  return (
    <div
      className="h-screen flex overflow-hidden"
      onDragOver={(e) => {
        if (canUpload && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={async (e) => {
        if (!canUpload) return;
        e.preventDefault();
        setDragging(false);
        startUploads(await extractDroppedItems(e.dataTransfer));
      }}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        aria-label="Upload files"
        onChange={(e) => {
          startUploads(Array.from(e.target.files || []).map((file) => ({ file, relativeDir: '' })));
          e.target.value = '';
        }}
      />
      <input
        ref={folderInput}
        type="file"
        // @ts-expect-error webkitdirectory is not in React's types but every desktop browser supports it
        webkitdirectory="true"
        multiple
        className="hidden"
        aria-label="Upload folder"
        onChange={(e) => {
          startUploads(
            Array.from(e.target.files || []).map((file) => ({
              file,
              relativeDir: file.webkitRelativePath.split('/').slice(0, -1).join('/'),
            }))
          );
          e.target.value = '';
        }}
      />

      <div className="hidden lg:block shrink-0">{sidebar}</div>
      {navOpen && (
        <div className="lg:hidden fixed inset-0 z-40 bg-black/60" onClick={(e) => e.target === e.currentTarget && setNavOpen(false)}>
          {sidebar}
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <GlobalHeader
          onOpenSearch={setSearchFilter}
          onOpenNav={() => setNavOpen(true)}
          transfersActive={activeUploads > 0}
          transfersOpen={queueOpen}
          onToggleTransfers={() => setQueueOpen((o) => !o)}
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await refresh();
            setRefreshing(false);
          }}
        />
        <div className="relative flex-1 min-h-0 flex">
          <main className="flex-1 min-w-0 overflow-y-auto">
            {loadError && <Alert className="mx-4 md:mx-6 mt-4 md:mt-6">{loadError}</Alert>}
            {renderView()}
          </main>
          {inspectId && (
            <FileInspectorDrawer nodeId={inspectId} revision={revision} onClose={closeInspector} actions={actions} />
          )}
          {dragging && (
            <div className="absolute inset-4 z-40 rounded-lg border-2 border-dashed border-brand bg-canvas/90 flex flex-col items-center justify-center text-center pointer-events-none">
              <UploadCloud className="w-12 h-12 mb-4 text-brand-hover" />
              <p className="text-lg font-semibold text-ink">Drop files or folders to upload</p>
              <p className="mt-1.5 text-sm text-ink-sub">Interrupted transfers resume where they stopped.</p>
            </div>
          )}
        </div>
      </div>

      {queueOpen && (
        <TransferDrawer
          jobs={uploads.jobs}
          inspectorOpen={!!inspectId}
          onPause={uploads.pause}
          onResume={uploads.resume}
          onCancel={uploads.cancel}
          onClearFinished={uploads.clearFinished}
          onHide={() => setQueueOpen(false)}
        />
      )}

      {searchFilter && (
        <SearchModal
          initialFilter={searchFilter}
          onClose={() => setSearchFilter(null)}
          onLocate={(item) => {
            setSearchFilter(null);
            if (item.node_type === 'folder') go(folderRoute(item, item.id));
            else if (item.team_drive_id || item.owner_id === user.id) go(folderRoute(item, item.parent_id), item.id);
            // The parent of a file shared on its own is not readable, so stay put and show the file.
            else setInspectId(item.id);
          }}
          onShowAll={(query) => {
            setSearchFilter(null);
            go({ name: 'search', query });
          }}
        />
      )}
      {previewId && <FilePreviewModal nodeId={previewId} onClose={() => setPreviewId(null)} actions={actions} />}
      {versionsId && (
        <VersionHistoryDrawer
          nodeId={versionsId}
          revision={revision}
          keepVersions={capabilities.max_file_versions}
          onClose={() => setVersionsId(null)}
          onChanged={refresh}
        />
      )}
      {share && (
        <ShareModal
          target={share.target}
          initialTab={share.tab}
          defaultExpiryHours={prefs.linkExpiryHours}
          onClose={() => setShare(null)}
          onUpdated={refresh}
        />
      )}
      {reporting && <ReportModal item={reporting} onClose={() => setReporting(null)} onReported={loadSidebar} />}
      {membersOpen && drive && <TeamDriveMembersModal drive={drive} onClose={() => setMembersOpen(false)} />}
      {moving && (
        <NodeBrowserModal
          title={`Move ${plural(moving)}`}
          confirmLabel="Move Here"
          mode="folder"
          rootLabel={moving[0].team_drive_name || drive?.name || (moving[0].owner_id === user.id ? 'My Files' : 'Shared folder')}
          teamDriveId={moving[0].team_drive_id}
          startFolderId={moving[0].parent_id}
          allowRoot={!!moving[0].team_drive_id || moving[0].owner_id === user.id}
          excludeIds={moving.map((i) => i.id)}
          onClose={() => setMoving(null)}
          onConfirm={async ({ folderId }) => {
            const items = moving;
            await applyToEach(
              items,
              (i) =>
                apiFetch(`/api/v1/vfs/nodes/${i.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify(folderId ? { parent_id: folderId } : { move_to_root: true }),
                }),
              `Moved ${plural(items)}`
            );
            setMoving(null);
          }}
        />
      )}
    </div>
  );
};
