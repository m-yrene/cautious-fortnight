# Pitch Analysis — *Party Line: Traffic Engineer*

## Verdict
A strong, unusual pitch. The core loop is tight (**watch the busy hour → spot overloads and complaints →
build or upgrade → pay for it → repeat**), and history itself supplies the level design: every era brings a
scheduled threat the player can see coming. The main risk is scope; the fix is to make every system push on
a few shared quantities.

## What works
- **History does the level design.** Divestiture → price caps → the online boom → flat-rate dial-up → the Telecom
  Act → DOCSIS → fiber → the smartphone → PSPS → work from home. Each is a dated "boss fight" with a recognisable
  real-world cause, and the R&D head-start mechanic rewards reading ahead.
- **Choices you can't take back.** Load coils (cheap reach in 1985, no DSL in 1999), aerial vs underground,
  FTTN vs FTTP — this is Factorio-style tech debt in a setting nobody has made a game about.
- **An automation ladder that beats late-game tedium.** Hand-wiring → placing cabinets → brushes → "VP of Network
  Architecture" rule-setting. The point where you'd normally micromanage is exactly where you get promoted.
- **Voice.** The one-line glossary ("24 single lines in a trenchcoat") teaches without lecturing.

## Risks and how the build addresses them
| Risk | Resolution in this build |
|---|---|
| Scope sprawl | Everything reduces to four shared quantities: **capacity** (ports, trunks, PON, transit), **signal quality** (loop length, coils, aging), **reliability** (power, exposure, repairs) and **money**. Disasters, competitors, regulators and bondholders all act through these. |
| Per-call simulation is too slow for a browser | Demand is added up per building per step. **Erlang B** (the classic telephone-trunk formula) gives busy-signal odds on switches, trunks and modem banks; data links use utilisation. Particles are a sample of real flows, so they're honest but cheap. |
| Two clocks feel contradictory | Each year is shown as about two **representative busy days**. Traffic math uses the day clock; the money and history use the era clock. |
| Raw "data moved" makes the early eras worthless | **Score = data moved × reliability multiplier.** 99.9% = ×1.5 (win), 99.99% = ×2, 99.999% = ×3 (S+). |
| Win condition vs failure states | Complaints → letter → (after a sustained pattern) a fine with a **consent-agreement** option → three strikes → **bondholder hard mode** (capex released from profits; quick repayment earns a refinance offer). |
| Rate-of-return as just a number | It's a mechanic: under rate-of-return, building raises allowed revenue (the Averch–Johnson effect). The 1990 California **price-cap** switch freezes that into access/support revenue that erodes through the 2011 intercarrier-compensation reform, forcing broadband to carry the company. |

## Historical notes applied
- Independent telcos weren't rare (~1,300 in the US); SoCal had GTE/Contel territory, so the setting holds up.
- Flat-rate dial-up exploded in late 1996 (AOL's December 1996 switch), not 1991; 1991 is the start of the online boom.
- California's New Regulatory Framework (price caps) arrived in 1990.
- XGS-PON (2017) was the real GPON successor; NG-PON2 saw limited deployment. Both are offered.
- FTTH was exempted from unbundling in the 2003 Triennial Review Order; line sharing ended the same year.
- Scripted SoCal events: Whittier Narrows (1987), Landers (1992), Northridge (Jan 1994), El Niño (1997–98),
  the 2000–01 electricity crisis, the Cedar (2003) and Witch (2007) fires, PSPS (2019+), Ridgecrest (2019),
  WFH (2020), the 2023 atmospheric rivers.
- Vertical features (caller ID, call waiting, voicemail) are modelled as the 1990s profit engine they were.

## Accessibility
The magenta data gradient has an Okabe–Ito colour-blind alternative; every layer uses the same safe palette.
