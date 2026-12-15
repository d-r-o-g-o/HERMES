export type AccessLevel = 'none' | 'viewer' | 'uploader' | 'editor' | 'manager' | 'owner';

export interface UserGroupMembership {
  id: string;
  name: string;
  role: string;
}

export interface User {
  id: string;
  username: string;
  email: string;
  display_name: string;
  role: 'admin' | 'member';
  quota_bytes: number;
  used_bytes: number;
  must_change_password: boolean;
  auth_method?: string;
  groups?: UserGroupMembership[];
  bio?: string;
  avatar_updated_at?: string | null;
  has_avatar?: boolean;
}

export interface ServerCapabilities {
  chunk_size_bytes: number;
  max_upload_size_bytes: number;
  default_conflict_policy: 'auto_rename' | 'overwrite' | 'reject';
  trash_retention_days: number;
}

export interface MeResponse {
  user: User;
  csrf_token: string;
  client_ip: string;
  capabilities: ServerCapabilities;
}

export interface Breadcrumb {
  id: string;
  name: string;
}

export interface NodeItem {
  id: string;
  parent_id: string | null;
  owner_id: string | null;
  owner_display_name?: string;
  team_drive_id: string | null;
  team_drive_name?: string;
  space_type: 'personal' | 'team_drive';
  node_type: 'folder' | 'file';
  name: string;
  size_bytes: number;
  mime_type: string;
  sha256_hex?: string;
  version_num: number;
  is_starred?: boolean;
  share_count?: number;
  link_count?: number;
  shared_by_name?: string;
  shared_at?: string;
  is_trashed: boolean;
  trashed_at?: string;
  created_at: string;
  updated_at: string;
  effective_permission: AccessLevel;
}

export interface FileVersionItem {
  id: string;
  version_num: number;
  size_bytes: number;
  sha256_hex: string;
  created_by_name: string;
  created_at: string;
}

export interface NodeDetailsResponse {
  node: NodeItem;
  is_starred: boolean;
  owner_name: string;
  created_by_name: string;
  breadcrumbs: Breadcrumb[];
  versions: FileVersionItem[];
}

export interface TeamDrive {
  id: string;
  name: string;
  description: string;
  quota_bytes: number;
  used_bytes: number;
  member_count: number;
  effective_permission: AccessLevel;
  created_at: string;
  updated_at: string;
}

export interface ShareEntry {
  id: string;
  target_type: 'user' | 'group';
  target_user_id?: string;
  target_group_id?: string;
  target_name: string;
  target_subtext?: string;
  permission: 'viewer' | 'uploader' | 'editor' | 'manager';
  expires_at?: string | null;
  created_at: string;
}

export interface ShareLinkEntry {
  id: string;
  node_id?: string;
  node_name?: string;
  node_type?: 'folder' | 'file';
  size_bytes?: number;
  token: string;
  label: string;
  permission: 'viewer' | 'uploader';
  require_auth: boolean;
  has_password: boolean;
  max_downloads?: number | null;
  download_count: number;
  expires_at?: string | null;
  is_active?: boolean;
  created_by_name?: string;
  created_at: string;
}

export interface PersonalAccessToken {
  id: string;
  name: string;
  token?: string;
  token_prefix: string;
  scopes: string[];
  expires_at?: string | null;
  last_used_at?: string | null;
  last_used_ip?: string | null;
  revoked_at?: string | null;
  created_at: string;
}

export interface AdminOverview {
  users: { total: number; active: number };
  counts: {
    groups: number;
    team_drives: number;
    active_files: number;
    trashed_items: number;
    active_uploads: number;
  };
  storage: {
    disk_total_bytes: number;
    disk_free_bytes: number;
    disk_available_bytes: number;
    allocated_quota: number;
    logical_used_bytes: number;
    physical_blob_bytes: number;
  };
  network: {
    baseline_cidrs: string;
    active_cidrs: string;
  };
}

export interface AdminUser {
  id: string;
  username: string;
  email: string;
  display_name: string;
  role: 'admin' | 'member';
  quota_bytes: number;
  used_bytes: number;
  is_active: boolean;
  must_change_password: boolean;
  last_login_at?: string | null;
  last_login_ip?: string | null;
  created_at: string;
}

export interface AdminGroup {
  id: string;
  name: string;
  description: string;
  created_at: string;
  members: Array<{
    user_id: string;
    username: string;
    display_name: string;
    role: string;
  }>;
}

export interface RuntimeSettings {
  allowed_cidrs: string;
  max_upload_size_bytes: number;
  default_user_quota_bytes: number;
  trash_retention_days: number;
  default_conflict_policy: 'auto_rename' | 'overwrite' | 'reject';
}

export interface AuditLogItem {
  id: number;
  actor_user_id?: string | null;
  actor_username: string;
  ip_address: string;
  user_agent: string;
  action: string;
  target_type: string;
  target_id: string;
  target_name: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface UploadJob {
  localId: string;
  uploadId?: string;
  file: File;
  relativePath: string;
  parentId: string | null;
  teamDriveId: string | null;
  conflictPolicy: 'auto_rename' | 'overwrite' | 'reject';
  totalBytes: number;
  uploadedBytes: number;
  speedBps: number;
  status: 'queued' | 'uploading' | 'paused' | 'completed' | 'error' | 'cancelled';
  errorMessage?: string;
  sha256Hex?: string;
}
