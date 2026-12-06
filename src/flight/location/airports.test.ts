import { encodeIndex, encodeTile } from "@foss-earth/gazetteer";
import { describe, expect, it, vi } from "vitest";
import { GAZETTEER_DATA_URL, parseAirports } from "./lookup/searchAirports";
import { airportSpawn, distance } from "./airportGeometry";
import { createFlightLocationServices } from "./flightLocationServices";

const elements = [
  { type: "way", id: 1, center: { lat: 45, lon: -93 }, tags: { aeroway: "aerodrome", icao: "KTST", iata: "TST", name: "Test Airport", ele: "300" } },
  // Geometry goes west; ref order starts eastbound.
  { type: "way", id: 2, tags: { aeroway: "runway", ref: "09/27" }, geometry: [{ lat: 45, lon: -92.99 }, { lat: 45, lon: -93.01 }] },
  { type: "way", id: 3, tags: { aeroway: "runway", runway: "displaced_threshold" }, geometry: [{ lat: 45, lon: -93.01 }, { lat: 45, lon: -93.009 }] },
  { type: "way", id: 4, tags: { aeroway: "runway", disused: "yes", ref: "18/36" }, geometry: [{ lat: 45, lon: -93 }, { lat: 45.02, lon: -93 }] },
];
const noSettings = { get: () => undefined, has: () => false } as never;

function airportLookup(fetcher: (url: string) => Promise<unknown>) {
  return createFlightLocationServices(noSettings, {
    storage: null, fetch: fetcher as unknown as typeof fetch, nowMs: Date.now,
    createAbortController: () => new AbortController(),
    timers: { setTimeout: (callback, delay) => setTimeout(callback, delay), clearTimeout: handle => clearTimeout(handle as number) },
  }).searchAirports;
}

describe("airport positions", () => {
  it("maps runway directions correctly and excludes closed/displaced surfaces", () => {
    const [airport] = parseAirports(elements, "KTST");
    expect(airport.runways).toHaveLength(2);
    const east = airport.runways.find(r => r.label === "09")!;
    expect(east.headingDeg).toBeCloseTo(90, 1);
    expect(east.start.lonDeg).toBe(-93.009);
    expect(east.elevationMeters).toBe(300);
  });
  it("places departure on the centerline and arrival five miles before the threshold", () => {
    const runway = parseAirports(elements, "KTST")[0].runways.find(r => r.label === "09")!;
    const departure = airportSpawn(runway, "departure");
    expect(distance(departure, runway.start)).toBeCloseTo(50, 3);
    expect(departure.lonDeg).toBeGreaterThan(runway.start.lonDeg);
    const arrival = airportSpawn(runway, "arrival");
    expect(distance(arrival, runway.start)).toBeCloseTo(9260, 3);
    expect(arrival.lonDeg).toBeLessThan(runway.start.lonDeg);
    expect(arrival.altMeters).toBeCloseTo(300 + 15.24 + 9260 * Math.tan(Math.PI / 60), 3);
    expect(arrival.flightPreset.headingDeg).toBeCloseTo(90, 1);
    expect(() => airportSpawn({ ...runway, elevationMeters: undefined }, "departure")).toThrow("elevation");
  });
  it("fetches only the requested airport and reuses its cached result", async () => {
    const airport = { code: "KTST", name: "Test Airport", latDeg: 45, lonDeg: -93, elevationMeters: 300, runways: [
      { id: "KTST:09", label: "09", start: { latDeg: 45, lonDeg: -93.01 }, end: { latDeg: 45, lonDeg: -92.99 }, headingDeg: 90, lengthMeters: 1500, elevationMeters: 300 },
    ] };
    const index = encodeIndex([{ code: "KTST", z: 1, x: 0, y: 0, latDeg: 45, lonDeg: -93, elevationMeters: 300 }]);
    const tile = encodeTile(1, 0, 0, [airport]);
    const body = (bytes: Uint8Array) => ({ ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
    const fetcher = vi.fn(async (url: string) => body(url.endsWith("airports.idx") ? index : tile));
    const searchAirports = airportLookup(fetcher);
    const signal = new AbortController().signal;
    const airports = await searchAirports("ktst", signal);
    expect(airports[0].code).toBe("KTST");
    expect(airports[0].runways[0].label).toBe("09");
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      `${GAZETTEER_DATA_URL}/airports.idx`,
      `${GAZETTEER_DATA_URL}/tiles/1/0/0.bin`,
    ]);
    await searchAirports("KTST", signal);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("rejects invalid queries without network requests and propagates cancellation", async () => {
    const fetcher = vi.fn();
    const searchAirports = airportLookup(fetcher);
    await expect(searchAirports('KMSP";out;', new AbortController().signal)).rejects.toThrow("airport code");
    const controller = new AbortController(); controller.abort();
    await expect(searchAirports("KTST", controller.signal)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects a failed catalogue response instead of caching incomplete runway data", async () => {
    const searchAirports = airportLookup(async () => ({ ok: false, status: 502, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) }));
    await expect(searchAirports("KERR", new AbortController().signal)).rejects.toThrow("failed (502)");
  });
});
