# 0SFS flight app

Follow the [0SFS agent instructions](../.github/AGENTS.md)
([GitHub](https://github.com/0SFS/.github/blob/main/AGENTS.md)).

This app composes the aircraft, engines and features in sibling repositories.
It serves the simulator at `/fly/` and the phone controller at `/rc/`.

- For automated flight checks, `npm run llm-dev` serves HTTPS without the map key or QR code.
- For the pilot's own session, use `cd ~/gh/0sfs/fly && npm run dev`.
  The phone uses the printed HTTPS address or QR code. See the
  [phone setup](docs/development.md#testing-on-a-real-phone).
- A flight test plan named `<name>` opens at `https://localhost:7470/fly/test/<name>`.
