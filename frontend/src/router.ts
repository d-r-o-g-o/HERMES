import { useCallback, useEffect, useState } from 'react';

export type AdminTab = 'overview' | 'users' | 'files' | 'reports' | 'groups' | 'network' | 'audit';

export type Route =
  | { name: 'files'; folderId: string | null }
  | { name: 'drive'; driveId: string; folderId: string | null }
  | { name: 'shared'; folderId: string | null }
  | { name: 'starred' }
  | { name: 'links' }
  | { name: 'tokens' }
  | { name: 'trash' }
  | { name: 'settings' }
  | { name: 'search'; query: string }
  | { name: 'admin'; tab: AdminTab; userId?: string | null; folderId?: string | null };

const ADMIN_TABS: AdminTab[] = ['overview', 'users', 'files', 'reports', 'groups', 'network', 'audit'];

export function parseRoute(pathname: string, search: string): Route {
  const [head, a, b] = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  switch (head) {
    case 'drives':
      if (a) return { name: 'drive', driveId: a, folderId: b || null };
      break;
    case 'shared':
      return { name: 'shared', folderId: a || null };
    case 'starred':
    case 'links':
    case 'tokens':
    case 'trash':
    case 'settings':
      return { name: head };
    case 'search':
      return { name: 'search', query: new URLSearchParams(search).get('q') || '' };
    case 'admin': {
      const tab = ADMIN_TABS.includes(a as AdminTab) ? (a as AdminTab) : 'overview';
      if (tab !== 'files') return { name: 'admin', tab };
      const params = new URLSearchParams(search);
      return { name: 'admin', tab, userId: params.get('user'), folderId: params.get('folder') };
    }
    case 'files':
      return { name: 'files', folderId: a || null };
  }
  return { name: 'files', folderId: null };
}

export function routePath(route: Route): string {
  const tail = (id: string | null) => (id ? `/${encodeURIComponent(id)}` : '');
  switch (route.name) {
    case 'files':
      return `/files${tail(route.folderId)}`;
    case 'shared':
      return `/shared${tail(route.folderId)}`;
    case 'drive':
      return `/drives/${encodeURIComponent(route.driveId)}${tail(route.folderId)}`;
    case 'search':
      return `/search?q=${encodeURIComponent(route.query)}`;
    case 'admin': {
      const params = new URLSearchParams();
      if (route.userId) params.set('user', route.userId);
      if (route.folderId) params.set('folder', route.folderId);
      const query = params.toString();
      return `/admin/${route.tab}${query && `?${query}`}`;
    }
    default:
      return `/${route.name}`;
  }
}

export function useRoute(): [Route, (next: Route) => void] {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname, window.location.search));

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname, window.location.search));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((next: Route) => {
    const path = routePath(next);
    if (path !== window.location.pathname + window.location.search) window.history.pushState(null, '', path);
    setRoute(next);
  }, []);

  return [route, navigate];
}
