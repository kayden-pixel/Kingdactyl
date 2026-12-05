import { ErrorsPage } from './pages/Errors';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { useAuth } from './context/AuthContext';
import { Spinner } from './components/ui';
import { LoginPage } from './pages/Login';
import { OverviewPage } from './pages/Overview';
import { ConsolePage } from './pages/Console';
import { FileManagerPage } from './pages/FileManager';
import { PluginManagerPage } from './pages/PluginManager';
import { ConfigurationPage } from './pages/Configuration';
import { MinecraftPage } from './pages/Minecraft';
import { PlayersPage } from './pages/Players';
import { PerformancePage } from './pages/Performance';
import { BackupsPage } from './pages/Backups';
import { ScheduledTasksPage } from './pages/ScheduledTasks';
import { NetworkPage } from './pages/Network';
import { PermissionsPage } from './pages/Permissions';
import { AuditLogsPage } from './pages/AuditLogs';
import { SettingsPage } from './pages/Settings';

function FullPageLoader() {
  return (
    <div className="state-block" style={{ minHeight: '100vh' }}>
      <Spinner large />
      <p className="state-desc">Loading the KingDactyl panel…</p>
    </div>
  );
}

export function App() {
  const { user, loading } = useAuth();

  if (loading) return <FullPageLoader />;

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/overview" replace />} />
      <Route element={<AppShell />}>
        <Route path="/overview" element={<OverviewPage />} />
        <Route path="/console" element={<ConsolePage />} />
        <Route path="/errors" element={<ErrorsPage />} />
        <Route path="/files" element={<FileManagerPage />} />
        <Route path="/files/:path" element={<FileManagerPage />} />
        <Route path="/plugins" element={<PluginManagerPage />} />
        <Route path="/configuration" element={<ConfigurationPage />} />
        <Route path="/minecraft" element={<MinecraftPage />} />
        <Route path="/players" element={<PlayersPage />} />
        <Route path="/performance" element={<PerformancePage />} />
        <Route path="/backups" element={<BackupsPage />} />
        <Route path="/tasks" element={<ScheduledTasksPage />} />
        <Route path="/network" element={<NetworkPage />} />
        <Route path="/permissions" element={<PermissionsPage />} />
        <Route path="/audit" element={<AuditLogsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/overview" replace />} />
    </Routes>
  );
}
