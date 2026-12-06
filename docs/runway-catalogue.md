# Runway catalogue

Flight resolves an airport code from the packed catalogue, then computes the spawn locally. The format, the sources, the published URL, and the 2026-12-05 pack are in the [runway catalogue guide](https://github.com/foss-earth/gazetteer/blob/main/docs/runway-catalogue.md).

`GAZETTEER_DATA_URL` in `src/flight/location/lookup/searchAirports.ts` is `https://foss-earth.github.io/gazetteer-data/v1`. The lookup reads `airports.idx` once per session, then one tile. A code that is not in the index returns no airport and does not call Overpass. Elevation missing from the tile still falls back to FreeAirportDB. Nearby airports and place names are unchanged: FreeAirportDB and Nominatim.

Departure is 50 m along the selected runway from the threshold, less on a short runway, on the ground, paused. Arrival is 5 NM before the threshold on a 3° path, 50 ft above the threshold. `src/flight/location/airportGeometry.ts` computes both from the tile's thresholds. The runway controls credit OurAirports and FAA NASR.

The globe's copy of the lookup, in FOSS Earth engine, still calls Overpass. This app does not.
