import React from 'react';
import { useStore } from '../../lib/state/store';
import AgentFlowPanel from './AgentFlowPanel';
import AgentPanel from './AgentPanel';
import MemoryPanel from './MemoryPanel';
import MachinesPanel from './MachinesPanel';
import HubPanel from './HubPanel';
import QueuePanel from './QueuePanel';
import DatabasePanel from './DatabasePanel';
import FunctionPanel from './FunctionPanel';
import SourcePanel from './SourcePanel';
import TodoListPanel from './TodoListPanel';
import TriggerPanel from './TriggerPanel';
import ScheduledAgentPanel from './ScheduledAgentPanel';
import SessionContextPanel from './SessionContextPanel';
import TabSettingsPanel from './TabSettingsPanel';
import TodoPanel from './TodoPanel';
import SpaceLogPanel from './SpaceLogPanel';

export default function RightPanelHost() {
  const activeRightPanel = useStore((state) => state.activeRightPanel);

  switch (activeRightPanel) {
    case 'session-context':
      return <SessionContextPanel />;
    case 'session-manager':
      return <AgentPanel />;
    case 'memory':
      return <MemoryPanel />;
    case 'project-settings':
      return <TabSettingsPanel />;
    case 'agent-flow':
      return <AgentFlowPanel />;
    case 'machines':
      return <MachinesPanel />;
    case 'todos':
      return <TodoPanel />;
    case 'hub':
      return <HubPanel />;
    case 'queue':
      return <QueuePanel />;
    case 'trigger':
      return <TriggerPanel />;
    case 'database':
      return <DatabasePanel />;
    case 'function':
      return <FunctionPanel />;
    case 'source':
      return <SourcePanel />;
    case 'todoList':
      return <TodoListPanel />;
    case 'scheduled-agent':
      return <ScheduledAgentPanel />;
    case 'space-log':
      return <SpaceLogPanel />;
    default:
      return null;
  }
}
