import { AIChat } from './AIChat';
import { useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { brand as brandApi } from '../lib/api';
import {
  IconActivity,
  IconBackup,
  IconChevronLeft,
  IconChevronDown,
  IconClock,
  IconConsole,
  IconDashboard,
  IconFolder,
  IconLogout,
  IconMenu,
  IconNetwork,
  IconPanelLeft,
  IconPuzzle,
  IconScroll,
  IconServer,
  IconSettings,
  IconShield,
  IconSliders,
  IconUsers,
} from './icons';
import { Button } from './ui';

export interface NavEntry {
  path: string;
  label: string;
  icon: typeof IconDashboard;
  section: 'manage' | 'monitor' | 'system';
}

export const NAV_ENTRIES: NavEntry[] = [
  { path: '/overview', label: 'Overview', icon: IconDashboard, section: 'manage' },
  { path: '/console', label: 'Console', icon: IconConsole, section: 'manage' },
  { path: '/files', label: 'File Manager', icon: IconFolder, section: 'manage' },
  { path: '/plugins', label: 'Plugin Manager', icon: IconPuzzle, section: 'manage' },
  { path: '/configuration', label: 'Configuration', icon: IconSliders, section: 'manage' },
  { path: '/minecraft', label: 'Minecraft', icon: IconServer, section: 'manage' },
  { path: '/players', label: 'Players', icon: IconUsers, section: 'monitor' },
  { path: '/performance', label: 'Performance', icon: IconActivity, section: 'monitor' },
  { path: '/backups', label: 'Backups', icon: IconBackup, section: 'monitor' },
  { path: '/tasks', label: 'Scheduled Tasks', icon: IconClock, section: 'monitor' },
  { path: '/network', label: 'Network', icon: IconNetwork, section: 'system' },
  { path: '/permissions', label: 'Permissions', icon: IconShield, section: 'system' },
  { path: '/audit', label: 'Audit Logs', icon: IconScroll, section: 'system' },
  { path: '/settings', label: 'Settings', icon: IconSettings, section: 'system' },
];

const SECTION_LABELS: Record<NavEntry['section'], string> = {
  manage: 'Manage',
  monitor: 'Monitor',
  system: 'System',
};

const STORAGE_KEY = 'kingdactyl.sidebar.collapsed';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function AppShell() {
  const [collapsed, setCollapsed] = useState<boolean>(readCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [logo, setLogo] = useState<string | null>(null);
  const [youtube, setYoutube] = useState<string | null>(null);
  const { user, logout } = useAuth();
  const location = useLocation();

  // The logo is optional and is served by the panel, so it is loaded once.
  useEffect(() => {
    let cancelled = false;
    void brandApi
      .info()
      .then((info) => {
        if (!cancelled) {setLogo(info.logo);setYoutube(info.youtube ?? null);}
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
      } catch {
        /* storage unavailable — the preference simply is not persisted */
      }
      return next;
    });
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  const active = NAV_ENTRIES.find((entry) => location.pathname.startsWith(entry.path));

  const sections = (['manage', 'monitor', 'system'] as const).map((section) => ({
    section,
    entries: NAV_ENTRIES.filter((entry) => entry.section === section),
  }));

  return (
    <div className="app-shell">
      {mobileOpen && (
        <div className="scrim" onClick={() => setMobileOpen(false)} aria-hidden="true" />
      )}

      <aside
        className={`sidebar${collapsed ? ' collapsed' : ''}${mobileOpen ? ' mobile-open' : ''}`}
        aria-label="Primary navigation"
      >
        <div className="sidebar-brand">
          {logo ? (
            <img className="sidebar-brand-logo" src={logo} alt="" />
          ) : (
            <span className="sidebar-brand-mark" aria-hidden="true">
              <IconPuzzle size={18} />
            </span>
          )}
          <span className="sidebar-brand-text">
            <span className="sidebar-brand-name">KingDactyl</span>
            <span className="sidebar-brand-sub">Panel</span>
          </span>
        </div>

        <nav className="sidebar-nav">
          {sections.map(({ section, entries }) => (
            <div key={section}>
              <p className="sidebar-section-label">{SECTION_LABELS[section]}</p>
              <ul>
                {entries.map((entry) => {
                  const Icon = entry.icon;
                  return (
                    <li key={entry.path}>
                      <NavLink
                        to={entry.path}
                        className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
                        data-tooltip={entry.label}
                        title={collapsed ? entry.label : undefined}
                      >
                        <span className="nav-item-icon">
                          <Icon size={17} />
                        </span>
                        <span className="nav-item-label">{entry.label}</span>
                      </NavLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="sidebar-footer"><div className="row gap-2">
          <a href="https://discord.gg/uwDzfsysVs" target="_blank" rel="noreferrer" aria-label="Community Discord" title="Community Discord"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M6 5h12l3 13-5 2-2-3h-4l-2 3-5-2z"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/></svg></a>
          {youtube && <a href={youtube} target="_blank" rel="noreferrer" aria-label="Creator YouTube" title="Creator YouTube"><svg width="20" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="4"/><path d="m10 9 6 3-6 3z"/></svg></a>}
        </div>
          <div className="sidebar-user">
            <span className="avatar" aria-hidden="true">
              {(user?.username ?? '?').slice(0, 2)}
            </span>
            <span className="sidebar-user-meta">
              <span className="sidebar-user-name">{user?.username ?? 'Signed out'}</span>
              <span className="sidebar-user-role">{user?.role ?? '—'}</span>
            </span>
          </div>
          <div className="row gap-2">
            <Button
              className="sidebar-toggle"
              variant="ghost"
              size="sm"
              onClick={toggleCollapsed}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-pressed={collapsed}
            >
              {collapsed ? <IconChevronDown size={14} /> : <IconPanelLeft size={14} />}
              <span className="sidebar-toggle-label">Collapse</span>
            </Button>
            <Button
              className="sidebar-toggle"
              variant="ghost"
              size="sm"
              onClick={() => void logout()}
              aria-label="Sign out"
              title="Sign out"
            >
              <IconLogout size={14} />
            </Button>
          </div>
        </div>
      </aside>

      <div className={`main-region${collapsed ? ' sidebar-collapsed' : ''}`}>
        <header className="topbar">
          <Button
            className="mobile-only"
            variant="ghost"
            size="sm"
            iconOnly
            onClick={() => setMobileOpen((open) => !open)}
            aria-label={mobileOpen ? 'Close navigation' : 'Open navigation'}
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? <IconChevronLeft size={16} /> : <IconMenu size={16} />}
          </Button>
          <div>
            <p className="topbar-title">{active?.label ?? 'KingDactyl'}</p>
            <p className="topbar-breadcrumb">your Minecraft server</p>
          </div>
        </header>

        <main className="content">
          <Outlet />
          <AIChat />
        </main>
      </div>
    </div>
  );
}
