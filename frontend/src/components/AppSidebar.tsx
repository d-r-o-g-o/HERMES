import React from 'react';
import {
  ChevronDown,
  Folder,
  FolderKanban,
  FolderPlus,
  FolderUp,
  KeyRound,
  Link2,
  LogOut,
  Network,
  Settings,
  ShieldAlert,
  Star,
  Terminal,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import type { Route } from '../router';
import type { TeamDrive, User } from '../types';
import { formatBytes } from '../utils/format';
import { Menu } from './Menu';
import { Avatar, BrandMark, ProgressBar, quotaTone, Wordmark } from './ui';

interface AppSidebarProps {
  user: User;
  avatarUrl: string | null;
  clientIp: string;
  route: Route;
  navigate: (route: Route) => void;
  teamDrives: TeamDrive[];
  sharedCount: number;
  linkCount: number;
  openReports: number;
  canUpload: boolean;
  canCreateFolder: boolean;
  onUploadFiles: () => void;
  onUploadFolder: () => void;
  onNewFolder: () => void;
  onLogout: () => void;
}

const NavItem: React.FC<{
  active: boolean;
  icon: React.ReactNode;
  label: string;
  count?: number;
  danger?: boolean;
  onClick: () => void;
}> = ({ active, icon, label, count, danger, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-current={active ? 'page' : undefined}
    className={`relative w-full h-9 px-3 rounded-md flex items-center gap-2.5 text-sm font-medium text-left transition-colors ${
      active
        ? 'bg-brand-tint text-ink'
        : danger
        ? 'text-ink-sub hover:text-ink hover:bg-danger/[0.12]'
        : 'text-ink-sub hover:text-ink hover:bg-white/[0.04]'
    }`}
  >
    {active && <span className="absolute left-0 inset-y-1.5 w-[3px] rounded-full bg-brand" />}
    <span className={danger ? 'text-danger' : active ? 'text-brand-hover' : ''}>{icon}</span>
    <span className="truncate flex-1">{label}</span>
    {!!count && (
      <span className="min-w-[20px] h-[18px] px-1.5 rounded-full bg-elevated border border-line text-2xs leading-4 text-center text-ink-sub">
        {count}
      </span>
    )}
  </button>
);

const SectionLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="px-3 pt-1 pb-1.5 text-[10px] leading-4 font-semibold uppercase tracking-[0.06em] text-ink-mute">
    {children}
  </div>
);

export const AppSidebar: React.FC<AppSidebarProps> = ({
  user,
  avatarUrl,
  clientIp,
  route,
  navigate,
  teamDrives,
  sharedCount,
  linkCount,
  openReports,
  canUpload,
  canCreateFolder,
  onUploadFiles,
  onUploadFolder,
  onNewFolder,
  onLogout,
}) => {
  const quotaPct = user.quota_bytes > 0 ? (user.used_bytes / user.quota_bytes) * 100 : 0;
  const icon = 'w-4 h-4 shrink-0';
  const uploadHint = canUpload ? undefined : 'Open a folder you can write to first';

  return (
    <div className="w-[248px] h-full bg-surface border-r border-line flex flex-col">
      <div className="h-16 shrink-0 px-4 border-b border-line flex items-center gap-3">
        <BrandMark size={28} />
        <div className="min-w-0">
          <Wordmark />
          <div
            className="flex items-center gap-1.5 font-mono text-2xs text-ok truncate"
            title="The internal address HERMES sees you connecting from"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-ok" />
            {clientIp || 'LAN verified'}
          </div>
        </div>
      </div>

      <div className="px-4 pt-3 pb-4">
        <div className="flex h-[38px]" title={uploadHint}>
          <button
            type="button"
            disabled={!canUpload}
            onClick={onUploadFiles}
            className="btn-primary !h-full flex-1 !rounded-r-none"
          >
            <Upload className="w-4 h-4" />
            Upload Files
          </button>
          <Menu
            label="More upload options"
            className="btn-primary !h-full !w-[34px] !px-0 !rounded-l-none !border-l-white/[0.18]"
            items={[
              ...(canUpload
                ? [{ label: 'Upload Folder', icon: <FolderUp className="w-4 h-4" />, onSelect: onUploadFolder }]
                : []),
              {
                label: 'CLI Stream Command',
                icon: <Terminal className="w-4 h-4" />,
                onSelect: () => navigate({ name: 'tokens' }),
              },
            ]}
          >
            <ChevronDown className="w-4 h-4" />
          </Menu>
        </div>
        <button
          type="button"
          disabled={!canCreateFolder}
          title={canCreateFolder ? undefined : uploadHint || 'You need Editor access here to create folders'}
          onClick={onNewFolder}
          className="btn-secondary w-full mt-2"
        >
          <FolderPlus className="w-4 h-4 text-ink-sub" />
          New Folder
        </button>
      </div>

      <nav aria-label="Main" className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-1">
        <NavItem
          active={route.name === 'files'}
          icon={<Folder className={icon} />}
          label="My Files"
          onClick={() => navigate({ name: 'files', folderId: null })}
        />
        <NavItem
          active={route.name === 'shared'}
          icon={<Users className={icon} />}
          label="Shared with Me"
          count={sharedCount}
          onClick={() => navigate({ name: 'shared', folderId: null })}
        />
        <NavItem
          active={route.name === 'starred'}
          icon={<Star className={icon} />}
          label="Starred"
          onClick={() => navigate({ name: 'starred' })}
        />
        <NavItem
          active={route.name === 'links'}
          icon={<Link2 className={icon} />}
          label="Internal Links"
          count={linkCount}
          onClick={() => navigate({ name: 'links' })}
        />
        <NavItem
          active={route.name === 'tokens'}
          icon={<KeyRound className={icon} />}
          label="CLI & API Tokens"
          onClick={() => navigate({ name: 'tokens' })}
        />
        <NavItem
          active={route.name === 'trash'}
          icon={<Trash2 className={icon} />}
          label="Trash"
          danger
          onClick={() => navigate({ name: 'trash' })}
        />

        {teamDrives.length > 0 && (
          <div className="!mt-3 pt-3 border-t border-line space-y-1">
            <SectionLabel>Team Drives</SectionLabel>
            {teamDrives.map((td) => (
              <NavItem
                key={td.id}
                active={route.name === 'drive' && route.driveId === td.id}
                icon={<FolderKanban className={icon} />}
                label={td.name}
                onClick={() => navigate({ name: 'drive', driveId: td.id, folderId: null })}
              />
            ))}
          </div>
        )}

        {user.role === 'admin' && (
          <div className="!mt-3 pt-3 border-t border-line space-y-1">
            <SectionLabel>Administration</SectionLabel>
            <NavItem
              active={route.name === 'admin' && ['overview', 'users', 'groups'].includes(route.tab)}
              icon={<Users className={icon} />}
              label="Users & Quotas"
              onClick={() => navigate({ name: 'admin', tab: 'users' })}
            />
            <NavItem
              active={route.name === 'admin' && ['files', 'reports'].includes(route.tab)}
              icon={<ShieldAlert className={icon} />}
              label="Files & Reports"
              count={openReports}
              onClick={() => navigate({ name: 'admin', tab: openReports ? 'reports' : 'files' })}
            />
            <NavItem
              active={route.name === 'admin' && ['network', 'audit'].includes(route.tab)}
              icon={<Network className={icon} />}
              label="Network & Audit"
              onClick={() => navigate({ name: 'admin', tab: 'network' })}
            />
          </div>
        )}
      </nav>

      <div className="shrink-0 p-4 border-t border-line">
        <div className="mb-2 flex items-baseline justify-between gap-2 text-2xs">
          <span className="text-ink-sub">Storage</span>
          <span className="text-ink-mute whitespace-nowrap">
            {formatBytes(user.used_bytes)} of {formatBytes(user.quota_bytes)} ({Math.round(quotaPct)}%)
          </span>
        </div>
        <ProgressBar value={quotaPct} tone={quotaTone(quotaPct)} label="Personal storage used" />

        <div className="mt-3.5 flex items-center gap-2">
          <Avatar name={user.display_name || user.username} src={avatarUrl} />
          <div className="min-w-0 flex-1">
            <div className="text-sm leading-4 font-semibold text-ink truncate" title={user.display_name}>
              {user.username}
            </div>
            <div className="text-2xs text-ink-mute">{user.role === 'admin' ? 'Admin' : 'Member'}</div>
          </div>
          <div className="flex shrink-0">
            <button
              type="button"
              title="CLI tokens"
              aria-label="CLI tokens"
              className="icon-btn !w-7 !h-7"
              onClick={() => navigate({ name: 'tokens' })}
            >
              <KeyRound className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Account settings"
              aria-label="Account settings"
              className={`icon-btn !w-7 !h-7 ${route.name === 'settings' ? '!text-brand-hover' : ''}`}
              onClick={() => navigate({ name: 'settings' })}
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Sign out"
              aria-label="Sign out"
              className="icon-btn-danger !w-7 !h-7"
              onClick={onLogout}
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
