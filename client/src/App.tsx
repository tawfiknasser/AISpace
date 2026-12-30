import React, { useEffect, useRef } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import Toolbar from './components/graph/Toolbar';
import Canvas from './components/graph/Canvas';
import SessionsPanel from './components/panels/SessionsPanel';
import TabBar from './components/graph/TabBar';
import SpaceExplorer from './components/panels/SpaceExplorer';
import ContextTimeline from './components/sessions/ContextTimeline';
import CustomDefinitionDialog from './components/dialogs/CustomDefinitionDialog';
import RightPanelHost from './components/panels/RightPanelHost';
import SystemDashboard from './components/spaces/SystemDashboard';
import SessionReviewDialog from './components/documents/SessionReviewDialog';
import MarkdownDocumentDialog from './components/documents/MarkdownDocumentDialog';
import ScheduledAgentsSpace from './components/spaces/ScheduledAgentsSpace';
import ReleasesSpace from './components/spaces/ReleasesSpace';
import SettingsSpace from './components/spaces/SettingsSpace';
import SpaceTransferDialog from './components/dialogs/SpaceTransferDialog';
import PatternLibrary from './components/dialogs/PatternLibrary';
import { useStore } from './lib/state/store';
import { useWebSocket } from './hooks/useWebSocket';
import { loadDefaultCli } from './hooks/useCli';
import { syncCopilotApp } from './lib/api/api';

export default function App() {
  const sessions = useStore((state) => state.sessions);
  const setActiveTab = useStore((state) => state.setActiveTab);
  const focusSession = useStore((state) => state.focusSession);
  const focusedCopilotSession = useRef<string | null>(null);
  const reviewSessionId = useStore((state) => state.reviewSessionId);
  const documentEditorId = useStore((state) => state.documentEditorId);
  const scheduledSpaceOpen = useStore((state) => state.scheduledSpaceOpen);
  const releasesSpaceOpen = useStore((state) => state.releasesSpaceOpen);
  const settingsOpen = useStore((state) => state.settingsOpen);
  const explorerOpen = useStore((state) => state.explorerOpen);
  const openScheduledSpace = useStore((state) => state.openScheduledSpace);

  // Initialize WebSocket
  useWebSocket();

  // Ask the server to reconcile Copilot before its authoritative WebSocket
  // snapshot arrives. The socket owns hydration so REST responses cannot race
  // newer live events and overwrite them.
  useEffect(() => {
    const activeCopilotSessionId =
      new URLSearchParams(window.location.search).get('copilotSessionId');

    void syncCopilotApp(activeCopilotSessionId).catch(() => null);
  }, []);

  // Known before the first dialog opens, so none of them shows the wrong CLI first.
  useEffect(() => { void loadDefaultCli(); }, []);

  // Links in Teams/email messages open the run: /?scheduledRun=<id>
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const runId = params.get('scheduledRun');
    if (!runId) return;
    openScheduledSpace(runId);
    params.delete('scheduledRun');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  }, [openScheduledSpace]);

  // The Copilot canvas opens /?session=<AI Space id> or /?copilotSessionId=<id>.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get('session');
    const activeCopilotSessionId = params.get('copilotSessionId');
    const key = sessionId ?? activeCopilotSessionId;
    if (!key || focusedCopilotSession.current === key) return;
    const active = sessions.find((session) => sessionId
      ? session.id === sessionId
      : session.copilot_session_id === activeCopilotSessionId);
    if (!active) return;
    focusedCopilotSession.current = key;
    if (active.tab_id) setActiveTab(active.tab_id);
    focusSession(active.id);
  }, [sessions, setActiveTab, focusSession]);

  return (
    <div className="h-[100dvh] w-full flex flex-col overflow-hidden">
      <Toolbar />
      <TabBar />
      {/* The provider lets the sessions panel centre the canvas on a session */}
      <ReactFlowProvider>
        <div className="relative flex-1 flex overflow-hidden">
          {explorerOpen && <SpaceExplorer />}
          <SessionsPanel />
          <Canvas />
          <RightPanelHost />
        </div>
      </ReactFlowProvider>
      <ContextTimeline />
      {reviewSessionId && <SessionReviewDialog key={reviewSessionId} sessionId={reviewSessionId} />}
      {documentEditorId && <MarkdownDocumentDialog key={documentEditorId} documentId={documentEditorId} />}
      <CustomDefinitionDialog />
      <SystemDashboard />
      {scheduledSpaceOpen && <ScheduledAgentsSpace />}
      {releasesSpaceOpen && <ReleasesSpace />}
      {settingsOpen && <SettingsSpace />}
      <SpaceTransferDialog />
      <PatternLibrary />
    </div>
  );
}
