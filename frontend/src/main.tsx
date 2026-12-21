export { navigation } from './navigation';
import { render } from 'solid-js/web';
export { assistInput } from './AgentFill';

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

let dispose: (() => void) | undefined;

export function mountExploreWorkbench(opts: MountOptions) {
  unmountExploreWorkbench();
  opts.container.replaceChildren();
  dispose = render(
    () => (
      <ExploreWorkbench
        bridge={opts.bridge}
        initialData={opts.data}
        initialChats={opts.chats}
        initialPins={opts.pins}
        initialRunning={opts.running}
        initialExperiment={opts.experiment}
      />
    ),
    opts.container,
  );
}

export function unmountExploreWorkbench() {
  dispose?.();
  dispose = undefined;
}
