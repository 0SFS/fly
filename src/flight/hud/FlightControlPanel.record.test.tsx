// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WindowOverlayProps } from 'foss-earth/shell';
import { createSettingsRegistry, FOSS_EARTH_PARAMETERS } from 'foss-earth/settings';
import { registerFlightSettings } from '../settings/registerFlightSettings';
import { FlightControlPanel, type FlightControlPanelSnapshot, type FlightPanelTab } from './FlightControlPanel';

const state = vi.hoisted(() => ({
  open: true,
  tabs: [] as string[],
  onTabVisibility: undefined as WindowOverlayProps<FlightPanelTab>['onTabVisibility'],
}));

vi.mock('foss-earth/shell', async importOriginal => ({
  ...await importOriginal<typeof import('foss-earth/shell')>(),
  WindowOverlay: ({ additionalTabs = [], renderAdditionalTab, onTabVisibility }: WindowOverlayProps<FlightPanelTab>) => {
    state.tabs = additionalTabs.map(tab => tab.id);
    state.onTabVisibility = onTabVisibility;
    return <>{state.open && state.tabs.includes('record') && renderAdditionalTab?.('record')}</>;
  },
}));

let root: Root;
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  state.open = true;
  state.onTabVisibility = undefined;
});

describe('Record tab', () => {
  it('mounts recordTab when supplied, retains its element across closing/reopening, and forwards onTabVisibility', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const settings = createSettingsRegistry({ storage: null });
    settings.register(FOSS_EARTH_PARAMETERS);
    const parameters = registerFlightSettings(settings);
    const onTabVisibility = vi.fn();
    const props = {
      settings,
      parameters,
      snapshot: { aircraftId: 'cessna-172', lodId: 'auto' } as FlightControlPanelSnapshot,
      overlayApiRef: { current: null },
      onTabVisibility,
    } as Parameters<typeof FlightControlPanel>[0];
    const render = () => act(async () => root.render(<FlightControlPanel {...props} />));

    await render();
    expect(state.tabs).not.toContain('record');

    const element = document.createElement('div');
    const recordBtn = document.createElement('button');
    const clicked = vi.fn();
    recordBtn.textContent = 'Record';
    recordBtn.addEventListener('click', clicked);
    element.append(recordBtn);

    props.recordTab = element;
    await render();
    expect(state.tabs).toContain('record');
    expect(element.isConnected).toBe(true);

    state.onTabVisibility?.('record', true);
    expect(onTabVisibility).toHaveBeenCalledWith('record', true);

    recordBtn.click();
    expect(clicked).toHaveBeenCalledOnce();

    state.open = false;
    await render();
    expect(element.isConnected).toBe(false);

    state.open = true;
    await render();
    expect(host.contains(element)).toBe(true);
    recordBtn.click();
    expect(clicked).toHaveBeenCalledTimes(2);
  });
});
