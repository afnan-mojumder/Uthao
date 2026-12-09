import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, h } from 'preact';
import { act } from 'preact/test-utils';
import worldDataJson from '../../../data/world.json';
import mirparaJson from '../../../data/districts/mirpara.json';
import fulgateJson from '../../../data/districts/fulgate.json';
import dhanbaghJson from '../../../data/districts/dhanbagh.json';
import mohakhalJson from '../../../data/districts/mohakhal.json';
import gulbariJson from '../../../data/districts/gulbari.json';
import puranparaJson from '../../../data/districts/puranpara.json';
import motinagarJson from '../../../data/districts/motinagar.json';
import type { DistrictData, WorldData } from '../../../src/sim/schemas';
import { RoadNetwork } from '../../../src/sim/road/RoadNetwork';
import { setLanguage, t } from '../../../src/ui/i18n';
import {
  MapScreen,
  buildMapModel,
  hitTestMapCanvas,
  worldToMap,
  MAP_LEGEND_ITEMS,
  type MapCalibration,
} from '../../../src/ui/map/MapScreen';
import { syncMapLiveFromSession } from '../../../src/ui/bindings';
import { mapLiveSignal, mapPlayerPosSignal } from '../../../src/ui/store';
import {
  getDefaultWorldData,
  getDefaultDistrictsSync,
  loadAllDistricts,
} from '../../../src/ui/map/worldAccessor';

const ALL_DISTRICTS: DistrictData[] = [
  mirparaJson as unknown as DistrictData,
  fulgateJson as unknown as DistrictData,
  dhanbaghJson as unknown as DistrictData,
  mohakhalJson as unknown as DistrictData,
  gulbariJson as unknown as DistrictData,
  puranparaJson as unknown as DistrictData,
  motinagarJson as unknown as DistrictData,
];

const WORLD = worldDataJson as unknown as WorldData;

class FakeText {
  nodeType = 3;
  data: string;
  parentNode: FakeElement | null = null;
  constructor(data: string) {
    this.data = data;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]!
      : null;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
}

type FakeNode = FakeElement | FakeText;

class FakeElement {
  nodeType = 1;
  tagName: string;
  attributes: Record<string, string> = {};
  style: Record<string, string | number> = {};
  childNodes: FakeNode[] = [];
  parentNode: FakeElement | null = null;
  listeners: Record<string, Array<(e?: unknown) => void>> = {};
  clientWidth = 800;
  clientHeight = 500;
  width = 800;
  height = 500;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]!
      : null;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  setAttribute(name: string, val: unknown): void {
    this.attributes[name] = String(val);
  }

  getAttribute(name: string): string | null {
    return name in this.attributes ? this.attributes[name]! : null;
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  addEventListener(type: string, cb: (e?: unknown) => void): void {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type]!.push(cb);
  }

  removeEventListener(type: string, cb: (e?: unknown) => void): void {
    const arr = this.listeners[type];
    if (!arr) return;
    this.listeners[type] = arr.filter((fn) => fn !== cb);
  }

  appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }

  insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    if (!ref) return this.appendChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    this.childNodes.splice(idx, 0, child);
    child.parentNode = this;
    return child;
  }

  removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  click(): void {
    for (const cb of this.listeners.click ?? []) {
      cb.call(this, {
        type: 'click',
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    }
  }

  getContext(): Record<string, (...args: never[]) => unknown> {
    const noop = () => {};
    return {
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      arc: noop,
      fill: noop,
      stroke: noop,
      save: noop,
      restore: noop,
      setLineDash: noop,
      fillText: noop,
      measureText: (text: string) => ({ width: text.length * 7 }),
    };
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }

  querySelectorAll(selector: string): FakeElement[] {
    const results: FakeElement[] = [];
    const testIdExact = /^\[data-testid="([^"]+)"\]$/.exec(selector);
    const testIdPrefix = /^\[data-testid\^="([^"]+)"\]$/.exec(selector);
    const visit = (el: FakeElement) => {
      const tid = el.getAttribute('data-testid');
      if (testIdExact && tid === testIdExact[1]) results.push(el);
      else if (testIdPrefix && tid?.startsWith(testIdPrefix[1]!)) results.push(el);
      for (const c of el.childNodes) {
        if (c instanceof FakeElement) visit(c);
      }
    };
    for (const c of this.childNodes) {
      if (c instanceof FakeElement) visit(c);
    }
    return results;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

async function withFakeDom(fn: (root: FakeElement) => Promise<void> | void): Promise<void> {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (txt: string) => new FakeText(txt),
  };
  (globalThis as Record<string, unknown>).window = { devicePixelRatio: 1 };
  const root = new FakeElement('div');
  try {
    await fn(root);
  } finally {
    render(null, root as unknown as Element);
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
  }
}

describe('P6.3 MapScreen 7-District World Model & Hit Testing', () => {
  beforeEach(() => {
    setLanguage('en');
  });

  it('worldAccessor provides worldData and all 7 Dhaka districts synchronously and asynchronously for P8.1', async () => {
    const w = getDefaultWorldData();
    const syncDistricts = getDefaultDistrictsSync();
    const asyncDistricts = await loadAllDistricts();

    expect(w.districts.length).toBe(7);
    expect(syncDistricts.map((d) => d.districtId).sort()).toEqual([
      'dhanbagh',
      'fulgate',
      'gulbari',
      'mirpara',
      'mohakhal',
      'motinagar',
      'puranpara',
    ]);
    expect(asyncDistricts.map((d) => d.districtId).sort()).toEqual(
      syncDistricts.map((d) => d.districtId).sort()
    );
  });

  it('ingests RoadNetwork.fromWorld with all 7 districts, connectors, routeNodes, POIs, and markers', () => {
    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const allNodes = net.getAllNodes();
    const mirNodes = allNodes.filter((n) => net.getNodeDistrict(n.nodeId) === 'mirpara');
    const fulNodes = allNodes.filter((n) => net.getNodeDistrict(n.nodeId) === 'fulgate');
    const dhanNodes = allNodes.filter((n) => net.getNodeDistrict(n.nodeId) === 'dhanbagh');
    const motNodes = allNodes.filter((n) => net.getNodeDistrict(n.nodeId) === 'motinagar');

    const routeIds = mirNodes.slice(0, 3).map((n) => n.nodeId);
    const pickupId = mirNodes[0]!.nodeId;
    const dropoffId = fulNodes[0]!.nodeId;
    const waypointId = dhanNodes[0]!.nodeId;
    const eventId = mirNodes[3]!.nodeId;
    const storyId = motNodes[0]!.nodeId;

    const model = buildMapModel({
      roadNetwork: net,
      worldData: WORLD,
      playerPos: { x: 250, z: 250 },
      routeNodes: routeIds,
      pickupNodeId: pickupId,
      dropoffNodeId: dropoffId,
      waypointNodeId: waypointId,
      roadEvents: [
        { id: 'ev_1', nodeId: eventId, type: 'waterlogging', severity: 0.7 },
      ],
      storyNodeIds: [storyId],
    });

    expect(model.districts.length).toBe(7);
    expect(model.connectors.length).toBe(WORLD.connectors.length);
    expect(model.connectors.length).toBeGreaterThanOrEqual(8);
    expect(model.nodes.length).toBe(allNodes.length);
    expect(model.segments.length).toBe(net.getAllSegments().length);
    expect(model.routePoints.length).toBe(3);
    expect(model.pickupPoint?.nodeId).toBe(pickupId);
    expect(model.dropoffPoint?.nodeId).toBe(dropoffId);
    expect(model.waypointPoint?.nodeId).toBe(waypointId);
    expect(model.eventPoints.length).toBe(1);
    expect(model.storyPoints.map((s) => s.nodeId)).toContain(storyId);

    const teaPois = model.pois.filter((p) => p.kind === 'teaStall');
    const fuelPois = model.pois.filter((p) => p.kind === 'fuel');
    const garagePois = model.pois.filter((p) => p.kind === 'garage');
    expect(teaPois.length).toBeGreaterThan(0);
    expect(fuelPois.length).toBeGreaterThan(0);
    expect(garagePois.length).toBeGreaterThan(0);
  });

  it('hitTestMapCanvas selects the TRUE closest node to click point and never defaults to nodes[0]', () => {
    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const model = buildMapModel({
      roadNetwork: net,
      worldData: WORLD,
    });

    const width = 800;
    const height = 500;
    const padX = 28;
    const padTop = 76;
    const padBottom = 36;

    const targetNode = model.nodes.find((n) => n.districtId === 'puranpara')!;
    expect(targetNode).toBeDefined();
    expect(targetNode.nodeId).not.toBe(model.nodes[0]!.nodeId);

    const projected = worldToMap(targetNode.x, targetNode.z, model.bounds, width, height, {
      padX,
      padTop,
      padBottom,
    });

    const hit = hitTestMapCanvas(
      projected.x + 8,
      projected.y - 6,
      model,
      [],
      width,
      height,
      { padX, padTop, padBottom }
    );

    expect(hit.kind).toBe('node');
    if (hit.kind === 'node') {
      expect(hit.node.nodeId).toBe(targetNode.nodeId);
    }
  });

  it('defines legend items covering roads, connectors, rivers, greenery, route, markers, and POIs', () => {
    const ids = MAP_LEGEND_ITEMS.map((item) => item.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'road',
        'connector',
        'river',
        'greenery',
        'route',
        'player',
        'pickup',
        'dropoff',
        'event',
        'story',
        'fuel',
        'garage',
        'tea',
        'waypoint',
      ])
    );

    setLanguage('en');
    for (const item of MAP_LEGEND_ITEMS) {
      expect(t(item.labelKey)).not.toBe(item.labelKey);
    }
    setLanguage('bn');
    for (const item of MAP_LEGEND_ITEMS) {
      expect(t(item.labelKey)).not.toBe(item.labelKey);
    }
  });

  it('renders Prototype Map label when hasMapAsset is false, hides it when true, and provides working Tea filter + legend UI', async () => {
    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const routeIds = net
      .getAllNodes()
      .filter((n) => net.getNodeDistrict(n.nodeId) === 'mirpara')
      .slice(0, 2)
      .map((n) => n.nodeId);

    await withFakeDom(async (root) => {
      render(
        h(MapScreen, {
          isOpen: true,
          roadNetwork: net,
          worldData: WORLD,
          playerPos: { x: 250, z: 250 },
          routeNodes: routeIds,
          hasMapAsset: false,
          onClose: vi.fn(),
        }),
        root as unknown as Element
      );

      expect(root.querySelectorAll('[data-testid="map-prototype-badge"]').length).toBe(1);
      const teaFilterBtn = root.querySelector('[data-testid="map-filter-tea"]');
      expect(teaFilterBtn).not.toBeNull();
      expect(teaFilterBtn?.getAttribute('aria-pressed')).toBe('false');
      teaFilterBtn?.click();
      await new Promise((r) => setTimeout(r, 15));
      expect(root.querySelector('[data-testid="map-filter-tea"]')?.getAttribute('aria-pressed')).toBe('true');

      const legendPanel = root.querySelector('[data-testid="map-legend-panel"]');
      expect(legendPanel).not.toBeNull();
      const legendText = legendPanel!.textContent.toLowerCase();
      expect(legendText).toContain('river');
      expect(legendText).toContain('green');

      expect(root.querySelectorAll('[data-testid^="map-district-badge-"]').length).toBe(7);

      render(
        h(MapScreen, {
          isOpen: true,
          roadNetwork: net,
          worldData: WORLD,
          hasMapAsset: true,
          onClose: vi.fn(),
        }),
        root as unknown as Element
      );
      expect(root.querySelectorAll('[data-testid="map-prototype-badge"]').length).toBe(0);
    });
  });

  it('preserves positive non-inverted projection and accurate closest-node hit testing on HiDPI (dpr = 2) mobile viewports', () => {
    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const model = buildMapModel({
      roadNetwork: net,
      worldData: WORLD,
    });
    const northNode = model.nodes.find((n) => n.districtId === 'mirpara')!;
    const southNode = model.nodes.find((n) => n.districtId === 'puranpara')!;
    const eastNode = model.nodes.find((n) => n.districtId === 'gulbari')!;

    for (const vp of [
      { width: 915, height: 296 },
      { width: 667, height: 259 },
    ]) {
      const pNorth1x = worldToMap(northNode.x, northNode.z, model.bounds, vp.width, vp.height, {
        dpr: 1,
      });
      const pNorth = worldToMap(northNode.x, northNode.z, model.bounds, vp.width, vp.height, {
        dpr: 2,
      });
      const pSouth = worldToMap(southNode.x, southNode.z, model.bounds, vp.width, vp.height, {
        dpr: 2,
      });
      const pEast = worldToMap(eastNode.x, eastNode.z, model.bounds, vp.width, vp.height, {
        dpr: 2,
      });

      expect(pNorth.x).toBeCloseTo(pNorth1x.x, 5);
      expect(pNorth.y).toBeCloseTo(pNorth1x.y, 5);
      expect(pNorth.y).toBeGreaterThanOrEqual(84);
      expect(pSouth.y).toBeGreaterThan(pNorth.y);
      expect(pSouth.y).toBeLessThanOrEqual(vp.height);
      expect(pEast.x).toBeGreaterThan(pNorth.x);
      expect(pEast.x - pNorth.x).toBeGreaterThan(30);

      const hit = hitTestMapCanvas(
        pSouth.x,
        pSouth.y,
        model,
        [],
        vp.width,
        vp.height,
        { dpr: 2 }
      );
      expect(hit.kind).toBe('node');
      if (hit.kind === 'node') {
        expect(hit.node.nodeId).toBe(southNode.nodeId);
      }
    }
  });

  it('clears stale selectedPoi when switching filter away from its kind and redraws on window resize', async () => {
    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const fuelPoi = net.getPois().find((p) => p.kind === 'fuel')!;
    let resizeHandler: (() => void) | undefined;
    let drawCount = 0;

    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const getCtxSpy = vi.spyOn(FakeElement.prototype, 'getContext').mockImplementation(() => {
      drawCount++;
      const noop = () => {};
      return {
        clearRect: noop,
        fillRect: noop,
        strokeRect: noop,
        beginPath: noop,
        moveTo: noop,
        lineTo: noop,
        closePath: noop,
        arc: noop,
        fill: noop,
        stroke: noop,
        save: noop,
        restore: noop,
        setLineDash: noop,
        fillText: noop,
      };
    });
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createTextNode: (txt: string) => new FakeText(txt),
    };
    (globalThis as Record<string, unknown>).window = {
      devicePixelRatio: 2,
      addEventListener: (ev: string, fn: () => void) => {
        if (ev === 'resize') resizeHandler = fn;
      },
      removeEventListener: () => {},
    };
    const root = new FakeElement('div');
    try {
      await act(() => {
        render(
          h(MapScreen, {
            isOpen: true,
            roadNetwork: net,
            worldData: WORLD,
            onClose: vi.fn(),
          }),
          root as unknown as Element
        );
      });

      expect(root.querySelector('[data-testid="map-canvas"]')).not.toBeNull();
      expect(typeof resizeHandler).toBe('function');
      expect(drawCount).toBe(1);
      await act(() => {
        root.querySelector(`[data-testid="map-poi-${fuelPoi.id}"]`)?.click();
      });
      expect(root.querySelector('[data-testid="map-poi-card"]')).not.toBeNull();

      // Switch to Tea filter -> stale fuel POI selection clears
      await act(() => {
        root.querySelector('[data-testid="map-filter-tea"]')?.click();
      });
      expect(root.querySelector('[data-testid="map-poi-card"]')).toBeNull();
      expect(root.querySelector('[data-testid="map-selection-card"]')).toBeNull();

      // Window resize triggers redraw while MapScreen is open
      const beforeResizeDraws = drawCount;
      await act(() => {
        resizeHandler?.();
      });
      expect(drawCount).toBeGreaterThan(beforeResizeDraws);
    } finally {
      await act(() => {
        render(null, root as unknown as Element);
      });
      getCtxSpy.mockRestore();
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  });
});

describe('T12.3 World Map Calibration, Live Markers, Shops, Asset & Waypoint Dispatch', () => {
  beforeEach(() => {
    setLanguage('en');
  });

  it('worldToMap(x, z, calibration) applies affine calibration stored in data/world.json and returns {u, v}', () => {
    const cal = (WORLD as WorldData & { calibration?: MapCalibration }).calibration;
    expect(cal).toBeDefined();

    const origin = worldToMap(0, 0, cal!);
    expect(origin.u).toBeCloseTo(0, 5);
    expect(origin.v).toBeCloseTo(0, 5);

    const center = worldToMap(900, 900, cal!);
    expect(center.u).toBeCloseTo(0.5, 5);
    expect(center.v).toBeCloseTo(0.5, 5);

    const farCorner = worldToMap(1800, 1800, cal!);
    expect(farCorner.u).toBeCloseTo(1, 5);
    expect(farCorner.v).toBeCloseTo(1, 5);

    const customCal: MapCalibration = {
      a: 0.001,
      b: 0.0002,
      tx: 0.1,
      c: -0.0001,
      d: 0.0008,
      ty: 0.05,
    };
    const customPt = worldToMap(200, 500, customCal);
    expect(customPt).toEqual({
      u: 0.001 * 200 + 0.0002 * 500 + 0.1,
      v: -0.0001 * 200 + 0.0008 * 500 + 0.05,
    });
  });

  it('supports shops legend/filter and dispatches onSetWaypoint when selecting a POI/node', async () => {
    expect(MAP_LEGEND_ITEMS.map((i) => i.id)).toContain('shops');

    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const onSetWaypoint = vi.fn();
    const marketPoi = net.getPois().find((p) => p.kind === 'market')!;
    expect(marketPoi).toBeDefined();

    await withFakeDom(async (root) => {
      await act(() => {
        render(
          h(MapScreen, {
            isOpen: true,
            roadNetwork: net,
            worldData: WORLD,
            waypointNodeId: null,
            onSetWaypoint,
            onClose: vi.fn(),
          }),
          root as unknown as Element
        );
      });

      const shopsFilter = root.querySelector('[data-testid="map-filter-shops"]');
      expect(shopsFilter).not.toBeNull();
      await act(() => {
        shopsFilter?.click();
      });
      expect(root.querySelector('[data-testid="map-filter-shops"]')?.getAttribute('aria-pressed')).toBe('true');

      const marketChip = root.querySelector(`[data-testid="map-poi-${marketPoi.id}"]`);
      expect(marketChip).not.toBeNull();
      await act(() => {
        marketChip?.click();
      });

      const wpBtn = root.querySelector('[data-testid="map-set-waypoint-btn"]');
      expect(wpBtn).not.toBeNull();
      await act(() => {
        wpBtn?.click();
      });
      expect(onSetWaypoint).toHaveBeenCalledWith(marketPoi.nodeId);
    });
  });

  it('shows localized "prototype map" label with no asset, and renders supplied asset + unobstructed district labels & docked legend when asset is present', async () => {
    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const drawnTexts: string[] = [];
    const drawOrder: string[] = [];

    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const getCtxSpy = vi.spyOn(FakeElement.prototype, 'getContext').mockImplementation(() => {
      const noop = () => {};
      return {
        clearRect: noop,
        fillRect: noop,
        strokeRect: noop,
        beginPath: noop,
        moveTo: noop,
        lineTo: noop,
        closePath: noop,
        arc: (...args: unknown[]) => {
          const r = Number(args[2] ?? 0);
          if (r >= 6) drawOrder.push('marker');
        },
        fill: noop,
        stroke: noop,
        save: noop,
        restore: noop,
        setLineDash: noop,
        fillText: (...args: unknown[]) => {
          const text = String(args[0] ?? '');
          drawnTexts.push(text);
          drawOrder.push(`label:${text}`);
        },
        measureText: (...args: unknown[]) => ({ width: String(args[0] ?? '').length * 7 }),
      };
    });
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createTextNode: (txt: string) => new FakeText(txt),
    };
    (globalThis as Record<string, unknown>).window = { devicePixelRatio: 1 };
    const root = new FakeElement('div');
    try {
      // Branch 1: No asset supplied -> prototype map label visible, no asset <img>
      setLanguage('en');
      await act(() => {
        render(
          h(MapScreen, {
            isOpen: true,
            roadNetwork: net,
            worldData: WORLD,
            hasMapAsset: false,
            onClose: vi.fn(),
          }),
          root as unknown as Element
        );
      });
      const protoBadge = root.querySelector('[data-testid="map-prototype-badge"]');
      expect(protoBadge).not.toBeNull();
      expect(protoBadge!.textContent.toLowerCase()).toContain('prototype map');
      expect(root.querySelector('[data-testid="map-asset-image"]')).toBeNull();

      // Branch 2: Asset supplied -> prototype badge hidden, <img> rendered, legend docked outside stage, all 7 district labels drawn after markers
      drawnTexts.length = 0;
      drawOrder.length = 0;
      await act(() => {
        render(
          h(MapScreen, {
            isOpen: true,
            roadNetwork: net,
            worldData: WORLD,
            hasMapAsset: true,
            mapAssetUrl: '/assets/map/dhaka.webp',
            playerPos: { x: 250, z: 250 },
            onClose: vi.fn(),
          }),
          root as unknown as Element
        );
      });

      expect(root.querySelector('[data-testid="map-prototype-badge"]')).toBeNull();
      const assetImg = root.querySelector('[data-testid="map-asset-image"]');
      expect(assetImg).not.toBeNull();
      expect(assetImg!.getAttribute('src')).toBe('/assets/map/dhaka.webp');

      // Legend is in the sidebar, outside the map stage (never covers map labels/asset)
      const sidebar = root.querySelector('[data-testid="map-sidebar"]');
      const stage = root.querySelector('[data-testid="map-stage"]');
      expect(sidebar).not.toBeNull();
      expect(stage).not.toBeNull();
      expect(sidebar!.querySelector('[data-testid="map-legend-panel"]')).not.toBeNull();
      expect(stage!.querySelector('[data-testid="map-legend-panel"]')).toBeNull();
      expect(stage!.querySelector('[data-testid="map-selection-card"]')).toBeNull();

      // All 7 district labels drawn, and drawn AFTER markers so markers never cover district labels
      for (const dist of WORLD.districts) {
        expect(drawnTexts).toContain(t(`district.${dist.districtId}`));
      }
      const lastMarkerIdx = drawOrder.lastIndexOf('marker');
      const firstLabelIdx = drawOrder.findIndex((item) => item.startsWith('label:'));
      expect(lastMarkerIdx).toBeGreaterThan(-1);
      expect(firstLabelIdx).toBeGreaterThan(lastMarkerIdx);
    } finally {
      await act(() => {
        render(null, root as unknown as Element);
      });
      getCtxSpy.mockRestore();
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  });

  it('syncMapLiveFromSession syncs player position, route, pickup, drop-off, events, and story markers from live GameSession', () => {
    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const allNodes = net.getAllNodes();
    const mirNodes = allNodes.filter((n) => net.getNodeDistrict(n.nodeId) === 'mirpara');
    const fulNodes = allNodes.filter((n) => net.getNodeDistrict(n.nodeId) === 'fulgate');
    const pickupNode = mirNodes[0]!;
    const dropoffNode = fulNodes[0]!;
    const seg = net.getAllSegments()[0]!;

    const fakeSession = {
      bike: { x: 412, z: 735 },
      road: net,
      ride: {
        roadNetwork: net,
        getTripState: () => 'EnRouteToPickup',
        getOutcome: () => null,
        getInterruptedFrom: () => null,
        getNoticeKey: () => null,
        getAppStatus: () => 'ok',
        getActiveWait: () => null,
        getPose: () => ({ x: 412, z: 735, heading: 0 }),
        getActiveRequest: () => ({
          requestId: 'req_live_1',
          pickupNodeId: pickupNode.nodeId,
          destinationNodeId: dropoffNode.nodeId,
        }),
        currentRoute: { nodeIds: [pickupNode.nodeId, dropoffNode.nodeId] },
      },
      gm: {
        waypointNodeId: 'poi_mirpara_garage',
        roadEvents: {
          getActiveEvents: () => [
            { id: 'ev_live_1', segmentId: seg.segmentId, kind: 'waterlogging', closesSegment: false },
          ],
        },
        missionManager: {
          getActiveReachTarget: () => null,
        },
      },
      getActiveFollowUp: () => null,
      getActiveMissionBeaconState: () => ({
        visible: true,
        nodeId: 'poi_mirpara_tea_stall',
      }),
    };

    syncMapLiveFromSession(fakeSession as never);

    expect(mapPlayerPosSignal.value).toEqual({ x: 412, z: 735 });
    expect(mapLiveSignal.value.routeNodes).toEqual([pickupNode.nodeId, dropoffNode.nodeId]);
    expect(mapLiveSignal.value.pickupNodeId).toBe(pickupNode.nodeId);
    expect(mapLiveSignal.value.dropoffNodeId).toBeNull();
    expect(mapLiveSignal.value.waypointNodeId).toBe('poi_mirpara_garage');
    expect(mapLiveSignal.value.activeEvents.length).toBe(1);
    expect(mapLiveSignal.value.storyNodeIds).toEqual(['poi_mirpara_tea_stall']);
  });

  it('caches manual waypoint route across repeated syncMapLiveFromSession calls and recomputes only on origin, waypoint, or event changes', () => {
    const net = RoadNetwork.fromWorld(WORLD, ALL_DISTRICTS);
    const mirNodes = net.getAllNodes().filter((n) => net.getNodeDistrict(n.nodeId) === 'mirpara');
    const fulNodes = net.getAllNodes().filter((n) => net.getNodeDistrict(n.nodeId) === 'fulgate');
    const startNode = mirNodes[0]!;
    const otherStartNode = mirNodes[Math.min(5, mirNodes.length - 1)]!;
    const wp1 = fulNodes[0]!;
    const wp2 = fulNodes[Math.min(2, fulNodes.length - 1)]!;
    const seg = net.getAllSegments()[0]!;

    const routeSpy = vi.spyOn(net, 'route');
    const nearestSpy = vi.spyOn(net, 'nearestNode');

    let activeEvents: Array<{ id: string; segmentId: string; kind: string; closesSegment: boolean }> = [];
    const bike = { x: startNode.x, z: startNode.z };
    const gm = {
      waypointNodeId: wp1.nodeId as string | null,
      weather: 'clear',
      clock: { minutes: 480 },
      roadEvents: {
        getActiveEvents: () => activeEvents,
        getClosedSegmentIds: () => activeEvents.filter((e) => e.closesSegment).map((e) => e.segmentId),
      },
      missionManager: {
        getActiveReachTarget: () => null,
      },
    };
    const fakeSession = {
      bike,
      road: net,
      ride: {
        roadNetwork: net,
        getTripState: () => 'Idle',
        getOutcome: () => null,
        getInterruptedFrom: () => null,
        getNoticeKey: () => null,
        getAppStatus: () => 'ok',
        getActiveWait: () => null,
        getPose: () => ({ x: bike.x, z: bike.z, heading: 0 }),
        getActiveRequest: () => null,
        currentRoute: null,
      },
      gm,
      getActiveFollowUp: () => null,
      getActiveDeliveryTarget: () => null,
      getActiveDeliveryRoute: () => null,
      getActiveMissionBeaconState: () => ({ visible: false, nodeId: '' }),
      getActiveMissionRoute: () => null,
    };

    try {
      // 1. Initial call computes manual waypoint route once
      syncMapLiveFromSession(fakeSession as never);
      expect(routeSpy).toHaveBeenCalledTimes(1);
      expect(mapLiveSignal.value.routeNodes.length).toBeGreaterThan(1);

      // 2. Repeated calls at identical position do NOT call route or nearestNode again
      syncMapLiveFromSession(fakeSession as never);
      syncMapLiveFromSession(fakeSession as never);
      expect(routeSpy).toHaveBeenCalledTimes(1);
      expect(nearestSpy).toHaveBeenCalledTimes(1);

      // 3. Tiny movement within the same nearest node checks nearestNode but does NOT re-run A* route
      bike.x = startNode.x + 0.1;
      syncMapLiveFromSession(fakeSession as never);
      expect(routeSpy).toHaveBeenCalledTimes(1);

      // 4. Moving to a different nearest node invalidates and recomputes route
      bike.x = otherStartNode.x;
      bike.z = otherStartNode.z;
      syncMapLiveFromSession(fakeSession as never);
      expect(routeSpy).toHaveBeenCalledTimes(2);

      // 5. Changing waypointNodeId invalidates and recomputes route
      gm.waypointNodeId = wp2.nodeId;
      syncMapLiveFromSession(fakeSession as never);
      expect(routeSpy).toHaveBeenCalledTimes(3);

      // 6. Changing active road events invalidates and recomputes route
      activeEvents = [
        { id: 'ev_cache_test', segmentId: seg.segmentId, kind: 'waterlogging', closesSegment: true },
      ];
      syncMapLiveFromSession(fakeSession as never);
      expect(routeSpy).toHaveBeenCalledTimes(4);

      // 7. Clearing waypoint clears route without extra route() calls
      gm.waypointNodeId = null;
      syncMapLiveFromSession(fakeSession as never);
      expect(routeSpy).toHaveBeenCalledTimes(4);
      expect(mapLiveSignal.value.routeNodes).toEqual([]);
    } finally {
      routeSpy.mockRestore();
      nearestSpy.mockRestore();
    }
  });
});
