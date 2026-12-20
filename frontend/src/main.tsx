export { assistInput } from './AgentFill';
import { render } from 'preact';
import { ExploreWorkbench } from './ExploreWorkbench';
import { ChatItem, ExploreState, HostBridge, PinsState } from './types';
import './workbench.css';

export interface MountOptions {
  container: HTMLElement;
  bridge: HostBridge;
  data: ExploreState;
  chats: ChatItem[];
  pins: PinsState;
  running: string[];
  experiment?: string;
}

let mountedContainer: HTMLElement | null = null;

export function mountExploreWorkbench(opts: MountOptions) {
  if (mountedContainer && mountedContainer !== opts.container) {
    render(null, mountedContainer);
  }
  mountedContainer = opts.container;
  opts.container.replaceChildren();
  render(
    <ExploreWorkbench
      bridge={opts.bridge}
      initialData={opts.data}
      initialChats={opts.chats}
      initialPins={opts.pins}
      initialRunning={opts.running}
      initialExperiment={opts.experiment}
    />,
    opts.container,
  );
}

export function unmountExploreWorkbench() {
  if (mountedContainer) {
    render(null, mountedContainer);
    mountedContainer = null;
  }
}
