import { encodeIndex, encodeTile } from "@foss-earth/gazetteer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { airportQuery, createFlightLocationServices } from "./flightLocationServices";

const signal = () => new AbortController().signal;
const city = { place_id: 1, display_name: "Minneapolis, Minnesota", lat: "44.97", lon: "-93.26", addresstype: "city" };
const response = (value: unknown) => ({ ok: true, json: async () => value });
const packed = (() => {
  const airport = { code: "KMSP", name: "Minneapolis-Saint Paul", latDeg: 45, lonDeg: -93, elevationMeters: 256, runways: [
    { id: "KMSP:35", label: "35", start: { latDeg: 45, lonDeg: -93 }, end: { latDeg: 45.02, lonDeg: -93 }, headingDeg: 0, lengthMeters: 2224, elevationMeters: 256 },
    { id: "KMSP:17", label: "17", start: { latDeg: 45.02, lonDeg: -93 }, end: { latDeg: 45, lonDeg: -93 }, headingDeg: 180, lengthMeters: 2224, elevationMeters: 256 },
  ] };
  const place = { code: "KMSP", z: 1, x: 0, y: 0, latDeg: 45, lonDeg: -93, elevationMeters: 256 };
  return { index: encodeIndex([place, { ...place, code: "MSP" }]), tile: encodeTile(1, 0, 0, [airport]) };
})();
const bytes = (value: Uint8Array) => ({ ok: true, arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) });
const noSettings = { get: () => undefined, has: () => false } as never;
let stored: Map<string, string>;

function services(fetcher: (url: string) => Promise<unknown>) {
  return createFlightLocationServices(noSettings, {
    storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); } },
    fetch: fetcher as unknown as typeof fetch, nowMs: Date.now,
    createAbortController: () => new AbortController(),
    timers: { setTimeout: (callback, delay) => setTimeout(callback, delay), clearTimeout: handle => clearTimeout(handle as number) },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-05T00:00:00Z"));
  stored = new Map();
});
afterEach(() => { vi.useRealTimers(); });

it("reads a trailing departure or arrival as the airport position", () => {
  expect(airportQuery(" KMSP Arrival ")).toEqual({ query: "KMSP", contribution: "arrival" });
  expect(airportQuery("Minneapolis departure")).toEqual({ query: "Minneapolis", contribution: "departure" });
  expect(airportQuery("arrival")).toEqual({ query: "arrival" });
});

it("restores geocoding, nearby airports, runways and elevation without network requests", async () => {
  const fetcher = vi.fn(async (url: string) => url.endsWith("airports.idx") ? bytes(packed.index)
    : url.endsWith(".bin") ? bytes(packed.tile)
    : response(url.includes("nominatim") ? [city]
      : { data: [{ code: "KMSP", iata: "MSP", name: "Minneapolis-Saint Paul", latitude: 45, longitude: -93, type: "large_airport" }] }));
  const first = services(fetcher);
  const locations = await first.searchLocations("Minneapolis departure", signal());
  const airports = await locations[0].loadChildren!(signal());
  const selected = await airports[0].resolve!(signal());
  expect(selected.hostData).toMatchObject({ airportMode: "departure", airport: { code: "KMSP", elevationMeters: 256 } });
  const { airport } = selected.hostData as { airport: { runways: { label: string; elevationMeters?: number }[] } };
  expect(airport.runways.find(runway => runway.label === "35")?.elevationMeters).toBe(256);
  expect(fetcher).toHaveBeenCalledTimes(4);
  first.dispose();
  const reloaded = services(fetcher);
  const restored = await reloaded.searchLocations("Minneapolis departure", signal());
  const nearby = await restored[0].loadChildren!(signal());
  expect((await nearby[0].resolve!(signal())).hostData).toEqual(selected.hostData);
  expect(fetcher).toHaveBeenCalledTimes(4);
});
