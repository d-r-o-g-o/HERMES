import type { AuditLogItem } from '../types';
import { formatBytes } from './format';

/** Past-tense wording for audit events, as shown in a person's activity list. */
const LABELS: Record<string, string> = {
  'auth.login_success': 'Signed in',
  'auth.login_failed': 'Failed sign-in',
  'auth.logout': 'Signed out',
  'auth.password_changed': 'Changed password',
  'auth.profile_updated': 'Updated profile',
  'auth.pat_created': 'Created access token',
  'auth.pat_revoked': 'Revoked access token',
  'auth.session_revoked': 'Ended a session',
  'file.uploaded': 'Uploaded file',
  'file.uploaded_direct': 'Uploaded file (CLI)',
  'file.downloaded': 'Downloaded file',
  'file.copied': 'Copied file',
  'file.version_restored': 'Restored earlier version',
  'file.version_deleted': 'Deleted earlier version',
  'folder.created': 'Created folder',
  'folder.downloaded_zip': 'Downloaded folder',
  'node.updated': 'Renamed or moved',
  'node.trashed': 'Moved to Trash',
  'node.restored': 'Restored from Trash',
  'node.purged': 'Deleted forever',
  'trash.emptied': 'Emptied Trash',
  'share.granted': 'Shared with someone',
  'share.revoked': 'Removed a share',
  'share_link.created': 'Created internal link',
  'share_link.updated': 'Changed internal link',
  'share_link.revoked': 'Revoked internal link',
  'share_link.downloaded': 'Downloaded through link',
  'share_link.uploaded': 'Uploaded through link',
  'team_drive.created': 'Created Team Drive',
  'team_drive.deleted': 'Deleted Team Drive',
  'report.created': 'Reported an item',
  'admin.file_check_started': 'Started file check',
  'system.file_damaged': 'Found damaged file',
  'admin.default_password_set': 'Changed default password',
  'admin.file_viewed': 'Reviewed file',
  'admin.file_downloaded': 'Downloaded file in review',
  'admin.file_trashed': 'Removed to Trash as admin',
  'admin.file_deleted': 'Deleted forever as admin',
  'admin.file_restored': 'Restored as admin',
  'admin.report_dismissed': 'Dismissed report',
  'admin.report_resolved': 'Resolved report',
};

export function auditLabel(action: string): string {
  if (LABELS[action]) return LABELS[action];
  const words = action.replace(/^[^.]*\./, '').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The few extra facts worth showing next to an event. */
export function auditNote(log: AuditLogItem): string {
  const m = log.metadata || {};
  const notes: string[] = [];
  if (typeof m.size_bytes === 'number') notes.push(formatBytes(m.size_bytes));
  if (m.source === 'folder_upload') notes.push('during folder upload');
  if (typeof m.owner === 'string') notes.push(`owner @${m.owner}`);
  if (typeof m.reason === 'string') notes.push(m.reason.replace(/_/g, ' '));
  return notes.join(' · ');
}
